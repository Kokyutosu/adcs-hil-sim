/** Node that produces or consumes telemetry packets. */
export type NodeName = 'sensor-sim' | 'adcs-computer';

/** Packet exchanged over the Redis bus. */
export interface TelemetryPacket {
  packetId: string;          // UUID
  runId: string;             // ID of the active run
  sequenceNumber: number;    // per source node, starts at 0, used to detect losses
  sourceNode: NodeName;
  targetNode: NodeName;
  /**
   * Creation time from the monotonic system clock shared by all containers of the stand.
   * It is not a UNIX wall-clock time and must not be compared with timestamps from
   * processes running on the Windows/macOS host.
   */
  sentTimestampMs: number;
  payload: { roll: number; pitch: number; yaw: number }; // degrees (sensor) or control command (computer)
}

/** Messages on the control channel. */
export type ControlMessage =
  | { type: 'run-started'; runId: string; deadlineMs: number }
  | { type: 'run-stopped'; runId: string }
  | { type: 'inject-lag'; delayMs: number; durationMs: number };

/**
 * Current time in milliseconds from the monotonic system clock shared by all processes
 * on the same Linux kernel (all Docker containers of the stand). It is not a UNIX
 * wall-clock time and must not be compared with timestamps from the Windows/macOS host.
 */
export const nowMs = (): number => Number(process.hrtime.bigint()) / 1e6;
