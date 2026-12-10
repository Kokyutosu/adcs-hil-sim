/**
 * Docker operations for the Technology Server: daemon checks, the hil-net
 * network, local simulator images and the lifecycle of run containers.
 */
import Docker from 'dockerode';
import type { ImageInfo } from '@hil/shared';

/**
 * Error thrown when the Docker daemon is not reachable.
 * Used to return HTTP 503 with a clear message.
 */
export class DockerUnavailableError extends Error {
  public readonly statusCode = 503;

  /**
   * Creates the error with the fixed HTTP 503 status.
   * @param message - Human-readable reason returned to the API client.
   */
  constructor(message: string) {
    super(message);
    this.name = 'DockerUnavailableError';
  }
}

/**
 * Manages Docker operations for the Technology Server.
 * Handles network, images, and container lifecycle for simulation runs.
 */
export class DockerManager {
  private readonly docker: Docker;
  private readonly networkName = 'hil-net';
  private readonly redisUrl = 'redis://hil-redis:6379';

  /**
   * Creates a DockerManager instance.
   * @param socketPath - Path to the Docker socket. Defaults to DOCKER_SOCKET env or /var/run/docker.sock.
   */
  constructor(socketPath?: string) {
    const path = socketPath ?? process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';
    this.docker = new Docker({ socketPath: path });
  }

  /**
   * Verifies that the Docker daemon is reachable.
   * @throws {DockerUnavailableError} If the daemon cannot be reached.
   */
  async checkDockerAvailable(): Promise<void> {
    try {
      await this.docker.ping();
    } catch (error) {
      throw new DockerUnavailableError(
        'Docker daemon is not reachable. Ensure the Docker socket is mounted and the daemon is running.',
      );
    }
  }

  /**
   * Ensures the hil-net network exists. Creates it if missing.
   * Never fails if the network already exists.
   * @throws {DockerUnavailableError} If the Docker daemon is not reachable.
   */
  async ensureNetwork(): Promise<void> {
    await this.checkDockerAvailable();

    const networks = await this.docker.listNetworks({
      filters: { name: [this.networkName] },
    });

    const exists = networks.some((n) => n.Name === this.networkName);
    if (!exists) {
      await this.docker.createNetwork({
        Name: this.networkName,
        Driver: 'bridge',
        CheckDuplicate: true,
      });
    }
  }

  /**
   * Lists local Docker images for the sensor and ADCS simulators.
   * @returns Array of ImageInfo with repository, tag, and image ID.
   */
  async listImages(): Promise<ImageInfo[]> {
    await this.checkDockerAvailable();

    const images = await this.docker.listImages();
    const result: ImageInfo[] = [];

    for (const image of images) {
      if (!image.RepoTags) {
        continue;
      }

      for (const tag of image.RepoTags) {
        const [repository, tagName] = tag.split(':');
        if (
          (repository === 'hil-sensor-sim' || repository === 'hil-adcs-computer') &&
          tagName
        ) {
          result.push({
            repository,
            tag: tagName,
            id: image.Id.replace('sha256:', ''),
          });
        }
      }
    }

    return result;
  }

  /**
   * Starts the sensor and ADCS containers for a run.
   * If the second container fails, the first one is removed (rollback).
   * @param runId - Unique run identifier.
   * @param sensorTag - Tag of the hil-sensor-sim image.
   * @param adcsTag - Tag of the hil-adcs-computer image.
   * @returns Object with sensorContainerId and adcsContainerId.
   * @throws {DockerUnavailableError} If the Docker daemon is not reachable.
   */
  async startRunContainers(
    runId: string,
    sensorTag: string,
    adcsTag: string,
  ): Promise<{ sensorContainerId: string; adcsContainerId: string }> {
    await this.checkDockerAvailable();
    await this.ensureNetwork();

    const sensorContainerName = `hil-${runId}-sensor`;
    const adcsContainerName = `hil-${runId}-adcs`;
    const labels = { 'hil.run': runId };
    const env = [
      `RUN_ID=${runId}`,
      `REDIS_URL=${this.redisUrl}`,
    ];

    let sensorContainerId: string | null = null;

    try {
      // Create and start sensor container
      const sensorContainer = await this.docker.createContainer({
        Image: `hil-sensor-sim:${sensorTag}`,
        name: sensorContainerName,
        Labels: labels,
        Env: env,
        HostConfig: {
          NetworkMode: this.networkName,
          RestartPolicy: { Name: 'no' },
        },
      });
      sensorContainerId = sensorContainer.id;
      await sensorContainer.start();

      // Create and start ADCS container
      const adcsContainer = await this.docker.createContainer({
        Image: `hil-adcs-computer:${adcsTag}`,
        name: adcsContainerName,
        Labels: labels,
        Env: env,
        HostConfig: {
          NetworkMode: this.networkName,
          RestartPolicy: { Name: 'no' },
        },
      });
      const adcsContainerId = adcsContainer.id;
      await adcsContainer.start();

      return { sensorContainerId, adcsContainerId };
    } catch (error) {
      // Rollback: remove sensor container if ADCS failed
      if (sensorContainerId) {
        try {
          const container = this.docker.getContainer(sensorContainerId);
          await container.stop({ t: 3 });
          await container.remove({ force: true });
        } catch {
          // Ignore rollback errors
        }
      }
      throw error;
    }
  }

  /**
   * Stops and removes all containers labelled with the given runId.
   * @param runId - Run identifier to stop containers for.
   */
  async stopRunContainers(runId: string): Promise<void> {
    await this.checkDockerAvailable();

    const containers = await this.docker.listContainers({
      all: true,
      filters: { label: [`hil.run=${runId}`] },
    });

    for (const containerInfo of containers) {
      try {
        const container = this.docker.getContainer(containerInfo.Id);
        await container.stop({ t: 3 });
        await container.remove({ force: true });
      } catch {
        // Ignore errors for individual containers
      }
    }
  }

  /**
   * Gets the status of containers for a specific run.
   * @param runId - Run identifier.
   * @returns Array of container status with name, short ID, and state.
   */
  async getContainerStatuses(runId: string): Promise<
    Array<{ name: string; id: string; state: string }>
  > {
    await this.checkDockerAvailable();

    const containers = await this.docker.listContainers({
      all: true,
      filters: { label: [`hil.run=${runId}`] },
    });

    return containers.map((c) => ({
      name: c.Names?.[0]?.replace(/^\//, '') ?? 'unknown',
      // Use the 12-character short form, the same form shown by docker ps.
      id: c.Id.substring(0, 12),
      state: c.State,
    }));
  }

  /**
   * Lists all containers with the hil.run label.
   * @returns Array of container info with ID, Names, Labels, and State.
   */
  async listLabelledContainers(): Promise<
    Array<{ Id: string; Names: string[]; Labels: Record<string, string>; State: string }>
  > {
    await this.checkDockerAvailable();

    return this.docker.listContainers({
      all: true,
      filters: { label: ['hil.run'] },
    });
  }

  /**
   * Stops and removes a container by ID.
   * @param containerId - Container ID to stop and remove.
   */
  async stopAndRemoveContainer(containerId: string): Promise<void> {
    await this.checkDockerAvailable();
    try {
      const container = this.docker.getContainer(containerId);
      await container.stop({ t: 3 });
      await container.remove({ force: true });
    } catch {
      // Ignore errors
    }
  }
}