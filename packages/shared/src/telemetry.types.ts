/** Node that produces or consumes telemetry packets. */
export type NodeName = 'sensor-sim' | 'adcs-computer';

/** Packet exchanged over the Redis bus. */
export interface TelemetryPacket {
  packetId: string;          // UUID
  runId: string;             // ID of the active run
  sequenceNumber: number;    // per source node, starts at 0, used to detect losses
  sourceNode: NodeName;
  targetNode: NodeName;
  sentTimestampMs: number;   // created with nowMs() BEFORE any artificial delay
  payload: { roll: number; pitch: number; yaw: number }; // degrees (sensor) or control command (computer)
}

/** Messages on the control channel. */
export type ControlMessage =
  | { type: 'run-started'; runId: string; deadlineMs: number }
  | { type: 'run-stopped'; runId: string }
  | { type: 'inject-lag'; delayMs: number; durationMs: number };

/** Sub-millisecond wall-clock time shared by all containers on one Docker host. */
export const nowMs = (): number => performance.timeOrigin + performance.now();
