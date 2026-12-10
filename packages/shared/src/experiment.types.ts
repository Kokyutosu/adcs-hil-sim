/**
 * Experiment and run DTOs shared by the Technology Server, the Model Time
 * Manager and the web UI.
 */
import type { NodeName } from './telemetry.types';

/** Lifecycle status of a run. */
export type RunStatus = 'running' | 'stopped' | 'failed';

/** Saved experiment configuration that a run is started from. */
export interface Experiment {
  id: string;
  name: string;
  sensorVersion: string;
  adcsVersion: string;
  deadlineMs: number;
  createdAt: string; // ISO 8601 timestamp
}

/** One execution of an experiment with its containers and result counters. */
export interface Run {
  id: string;
  experimentId: string;
  status: RunStatus;
  startedAt: string;         // ISO 8601 timestamp
  stoppedAt: string | null;  // null while the run is active
  sensorContainerId: string | null;
  adcsContainerId: string | null;
  violationCount: number;
}

/** Body of POST /api/experiments. */
export interface CreateExperimentRequest {
  name: string;
  sensorVersion: string;
  adcsVersion: string;
  deadlineMs: number;
}

/** Local Docker image available for a simulator. */
export interface ImageInfo {
  repository: string; // for example hil-sensor-sim
  tag: string;        // for example v1.0
  id: string;         // Docker image ID
}

/** Runtime status of one simulator container of an active run. */
export interface ContainerInfo {
  node: NodeName;
  containerId: string;
  containerName: string; // hil-<runId>-sensor or hil-<runId>-adcs
  status: 'created' | 'running' | 'exited' | 'unknown';
}

/** Active run returned by GET /api/runs/active, including real container statuses. */
export interface ActiveRun extends Run {
  containers: ContainerInfo[];
}
