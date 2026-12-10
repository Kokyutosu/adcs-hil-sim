/**
 * Experiment and run management for the Technology Server: SQLite persistence,
 * Docker container orchestration and Redis control messages.
 */
import Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import Redis from 'ioredis';
import { DockerManager } from './docker.manager';
import type {
  Experiment,
  Run,
  CreateExperimentRequest,
  ImageInfo,
  ActiveRun,
  ContainerInfo,
  NodeName,
  ControlMessage,
} from '@hil/shared';

/** Database row for experiments table (snake_case). */
interface ExperimentRow {
  id: string;
  name: string;
  sensor_version: string;
  adcs_version: string;
  deadline_ms: number;
  created_at: string;
}

/** Database row for runs table (snake_case). */
interface RunRow {
  id: string;
  experiment_id: string;
  status: string;
  started_at: string;
  stopped_at: string | null;
  sensor_container_id: string | null;
  adcs_container_id: string | null;
  violation_count: number;
}

/** Database row for runs with experiment name (snake_case). */
interface RunWithExperimentRow extends RunRow {
  experimentName: string;
}

/** Maps database experiment row to Experiment type. */
function mapExperiment(row: ExperimentRow): Experiment {
  return {
    id: row.id,
    name: row.name,
    sensorVersion: row.sensor_version,
    adcsVersion: row.adcs_version,
    deadlineMs: row.deadline_ms,
    createdAt: row.created_at,
  };
}

/** Maps database run row to Run type. */
function mapRun(row: RunRow): Run {
  return {
    id: row.id,
    experimentId: row.experiment_id,
    status: row.status as Run['status'],
    startedAt: row.started_at,
    stoppedAt: row.stopped_at,
    sensorContainerId: row.sensor_container_id,
    adcsContainerId: row.adcs_container_id,
    violationCount: row.violation_count,
  };
}

/** Maps database run row with experiment name to Run with experimentName. */
function mapRunWithExperiment(row: RunWithExperimentRow): Run & { experimentName: string } {
  return {
    ...mapRun(row),
    experimentName: row.experimentName,
  };
}

/**
 * Application-level error with an HTTP status code.
 * Allows Fastify to return the correct status without catching specific error types.
 */
export class ServiceError extends Error {
  public readonly statusCode: number;

  /**
   * Creates a service error carrying the HTTP status to return.
   * @param statusCode - HTTP status code for the response.
   * @param message - Human-readable error message.
   */
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ServiceError';
    this.statusCode = statusCode;
  }
}

/**
 * Service layer for experiment and run management.
 * Combines database operations, Docker orchestration, and Redis control publishing.
 */
export class ExperimentService {
  private readonly db: Database.Database;
  private readonly docker: DockerManager;
  private readonly redis: Redis;

  /**
   * Creates an ExperimentService instance.
   * @param db - SQLite database connection.
   * @param docker - DockerManager for container operations.
   * @param redisUrl - Redis connection URL for publishing control messages.
   */
  constructor(db: Database.Database, docker: DockerManager, redisUrl: string) {
    this.db = db;
    this.docker = docker;
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 1,
      retryStrategy: () => null, // Disable retries for fast failure
    });

    // Reconcile stale runs on startup (fire-and-forget, errors logged inside)
    this.reconcileStaleRuns().catch((error) => {
      console.error('[ExperimentService] Unexpected error during startup reconciliation:', error);
    });
  }

  /**
   * Closes the Redis connection. Call on application shutdown.
   */
  async close(): Promise<void> {
    await this.redis.quit();
  }

  /**
   * Publishes a control message to the hil:control channel.
   * @param message - Control message to publish.
   */
  private async publishControl(message: ControlMessage): Promise<void> {
    await this.redis.publish('hil:control', JSON.stringify(message));
  }

  /**
   * Reconciles runs on backend startup.
   * - For runs with status 'running': stop/remove their containers, mark 'failed', set stopped_at, publish run-stopped.
   * - Removes any containers labelled hil.run whose run is not 'running' in the database.
   * If Docker is unreachable, logs a warning and continues (server must not crash).
   */
  private async reconcileStaleRuns(): Promise<void> {
    try {
      await this.docker.checkDockerAvailable();
    } catch {
      console.warn('[ExperimentService] Docker unavailable at startup, skipping container reconciliation');
      return;
    }

    // 1. Get all runs with status 'running' from database
    const runningRuns = this.db
      .prepare('SELECT id FROM runs WHERE status = ?')
      .all('running') as Array<{ id: string }>;

    for (const run of runningRuns) {
      try {
        // Stop and remove containers for this run
        await this.docker.stopRunContainers(run.id);

        // Mark run as failed in database
        this.db
          .prepare(
            'UPDATE runs SET status = ?, stopped_at = ? WHERE id = ? AND status = ?',
          )
          .run('failed', new Date().toISOString(), run.id, 'running');

        // Publish run-stopped so Model Time Manager can clean up
        await this.publishControl({ type: 'run-stopped', runId: run.id });

        console.log(`[ExperimentService] Reconciled stale run ${run.id}: marked failed, containers removed`);
      } catch (error) {
        console.error(`[ExperimentService] Failed to reconcile run ${run.id}:`, error);
      }
    }

    // 2. Find and remove any containers with label hil.run that don't have a 'running' run in DB
    try {
      const allLabelledContainers = await this.docker.listLabelledContainers();

      for (const containerInfo of allLabelledContainers) {
        const labelRunId = containerInfo.Labels?.['hil.run'];
        if (!labelRunId) {
          continue;
        }

        // Check if this runId exists and has status 'running' in DB
        const runRow = this.db
          .prepare('SELECT status FROM runs WHERE id = ?')
          .get(labelRunId) as { status: string } | undefined;

        if (!runRow || runRow.status !== 'running') {
          // Run doesn't exist or is not running - remove the container
          try {
            await this.docker.stopAndRemoveContainer(containerInfo.Id);
            console.log(`[ExperimentService] Removed orphan container ${containerInfo.Id} for run ${labelRunId}`);
          } catch (error) {
            console.error(`[ExperimentService] Failed to remove orphan container ${containerInfo.Id}:`, error);
          }
        }
      }
    } catch (error) {
      console.error('[ExperimentService] Failed to clean orphan containers:', error);
    }
  }

  /**
   * Validates that the given sensor and ADCS tags exist locally.
   * @throws {ServiceError} 400 if either tag is missing.
   */
  private async validateTags(sensorTag: string, adcsTag: string): Promise<void> {
    const images = await this.docker.listImages();
    const hasSensor = images.some(
      (img) => img.repository === 'hil-sensor-sim' && img.tag === sensorTag,
    );
    const hasAdcs = images.some(
      (img) => img.repository === 'hil-adcs-computer' && img.tag === adcsTag,
    );

    if (!hasSensor) {
      throw new ServiceError(400, `Sensor image hil-sensor-sim:${sensorTag} not found locally`);
    }
    if (!hasAdcs) {
      throw new ServiceError(400, `ADCS image hil-adcs-computer:${adcsTag} not found locally`);
    }
  }

  /**
   * Creates a new experiment configuration.
   * @param req - Experiment creation request.
   * @returns The created experiment.
   */
  async createExperiment(req: CreateExperimentRequest): Promise<Experiment> {
    // Validate deadline
    if (req.deadlineMs < 1 || req.deadlineMs > 10000) {
      throw new ServiceError(400, 'deadlineMs must be between 1 and 10000');
    }

    // Validate image tags exist
    await this.validateTags(req.sensorVersion, req.adcsVersion);

    const id = uuidv4();
    const createdAt = new Date().toISOString();

    this.db
      .prepare(
        'INSERT INTO experiments (id, name, sensor_version, adcs_version, deadline_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, req.name, req.sensorVersion, req.adcsVersion, req.deadlineMs, createdAt);

    return {
      id,
      name: req.name,
      sensorVersion: req.sensorVersion,
      adcsVersion: req.adcsVersion,
      deadlineMs: req.deadlineMs,
      createdAt,
    };
  }

  /**
   * Lists all experiments ordered by creation date (newest first).
   */
  listExperiments(): Experiment[] {
    const rows = this.db
      .prepare(
        'SELECT id, name, sensor_version, adcs_version, deadline_ms, created_at FROM experiments ORDER BY created_at DESC',
      )
      .all() as ExperimentRow[];

    return rows.map(mapExperiment);
  }

  /**
   * Starts a new run for the given experiment.
   * @param experimentId - ID of the experiment to run.
   * @returns The created run with container IDs.
   * @throws {ServiceError} 404 if experiment not found, 409 if another run is active.
   * @throws {DockerUnavailableError} 503 if the Docker daemon is not reachable.
   */
  async startRun(experimentId: string): Promise<Run> {
    // Check experiment exists
    const experimentRow = this.db
      .prepare('SELECT * FROM experiments WHERE id = ?')
      .get(experimentId) as ExperimentRow | undefined;

    if (!experimentRow) {
      throw new ServiceError(404, 'Experiment not found');
    }
    const experiment = mapExperiment(experimentRow);

    // Check no other run is active
    const activeRun = this.db
      .prepare('SELECT id FROM runs WHERE status = ?')
      .get('running') as { id: string } | undefined;

    if (activeRun) {
      throw new ServiceError(409, 'Another run is already active');
    }

    const runId = uuidv4();
    const startedAt = new Date().toISOString();

    // Insert run with running status
    this.db
      .prepare(
        'INSERT INTO runs (id, experiment_id, status, started_at, violation_count) VALUES (?, ?, ?, ?, 0)',
      )
      .run(runId, experimentId, 'running', startedAt);

    try {
      // Publish run-started BEFORE starting containers (intentional): the Model
      // Time Manager must know the runId and deadline before the first packet.
      await this.publishControl({
        type: 'run-started',
        runId,
        deadlineMs: experiment.deadlineMs,
      });

      // Start containers
      const { sensorContainerId, adcsContainerId } =
        await this.docker.startRunContainers(
          runId,
          experiment.sensorVersion,
          experiment.adcsVersion,
        );

      // Save container IDs
      this.db
        .prepare(
          'UPDATE runs SET sensor_container_id = ?, adcs_container_id = ? WHERE id = ?',
        )
        .run(sensorContainerId, adcsContainerId, runId);

      return {
        id: runId,
        experimentId,
        status: 'running',
        startedAt,
        stoppedAt: null,
        sensorContainerId,
        adcsContainerId,
        violationCount: 0,
      };
    } catch (error) {
      // Mark run as failed and publish run-stopped
      this.db
        .prepare('UPDATE runs SET status = ?, stopped_at = ? WHERE id = ?')
        .run('failed', new Date().toISOString(), runId);

      await this.publishControl({ type: 'run-stopped', runId });

      throw error;
    }
  }

  /**
   * Stops a running run.
   * @param runId - ID of the run to stop.
   * @returns The stopped run.
   * @throws {ServiceError} 404 if run not found, 409 if run is not running.
   */
  async stopRun(runId: string): Promise<Run> {
    const runRow = this.db
      .prepare('SELECT * FROM runs WHERE id = ?')
      .get(runId) as RunRow | undefined;

    if (!runRow) {
      throw new ServiceError(404, 'Run not found');
    }
    const run = mapRun(runRow);

    if (run.status !== 'running') {
      throw new ServiceError(409, 'Run is not running');
    }

    // Stop and remove containers
    await this.docker.stopRunContainers(runId);

    // Publish run-stopped
    await this.publishControl({ type: 'run-stopped', runId });

    const stoppedAt = new Date().toISOString();

    // Update run status
    this.db
      .prepare('UPDATE runs SET status = ?, stopped_at = ? WHERE id = ?')
      .run('stopped', stoppedAt, runId);

    return {
      ...run,
      status: 'stopped',
      stoppedAt,
    };
  }

  /**
   * Lists all runs with experiment name, newest first.
   */
  listRuns(): Array<Run & { experimentName: string }> {
    const rows = this.db
      .prepare(
        `SELECT r.*, e.name as experimentName
         FROM runs r
         JOIN experiments e ON r.experiment_id = e.id
         ORDER BY r.started_at DESC`,
      )
      .all() as RunWithExperimentRow[];

    return rows.map(mapRunWithExperiment);
  }

  /**
   * Gets the currently active run with real container statuses from Docker.
   * Returns null if no run is active.
   */
  async getActiveRun(): Promise<ActiveRun | null> {
    const runRow = this.db
      .prepare('SELECT * FROM runs WHERE status = ?')
      .get('running') as RunRow | undefined;

    if (!runRow) {
      return null;
    }
    const run = mapRun(runRow);

    // Get real container statuses from Docker
    let containerStatuses: Array<{ name: string; id: string; state: string }> = [];
    try {
      containerStatuses = await this.docker.getContainerStatuses(run.id);
    } catch {
      // Docker unavailable: still return the run so the UI can show and stop it.
    }

    const containers: ContainerInfo[] = containerStatuses.map((cs) => {
      const node = cs.name.endsWith('-sensor')
        ? ('sensor-sim' as NodeName)
        : ('adcs-computer' as NodeName);
      return {
        node,
        containerId: cs.id,
        containerName: cs.name,
        status: cs.state as ContainerInfo['status'],
      };
    });

    return {
      ...run,
      containers,
    };
  }

  /**
   * Lists local Docker images for sensor and ADCS simulators.
   */
  async listImages(): Promise<ImageInfo[]> {
    return this.docker.listImages();
  }
}