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

/** Metrics computed for a single source node. */
export interface NodeMetrics {
  /** Delay of the most recent packet (ms). */
  delayMs: number;
  /** Jitter between the two most recent packets (ms). */
  jitterMs: number;
  /** Running average of delay over all received packets (ms). */
  avgDelayMs: number;
  /** Running average of jitter over all received packets (ms). */
  avgJitterMs: number;
  /** Total number of packets received from this source node. */
  packetCount: number;
  /** Number of packets lost (detected from sequence number gaps). */
  lostCount: number;
  /** Sequence number of the last successfully processed packet. */
  lastSequenceNumber: number;
  /** Deadline status based on the most recent packet and a 2-second violation window. */
  deadlineStatus: 'OK' | 'VIOLATION';
}

/** Message sent over the WebSocket telemetry stream. */
export type TelemetryStreamMessage =
  | {
      type: 'metrics';
      /** ID of the currently active run, or null if no run is active. */
      runId: string | null;
      /** Deadline of the active run in milliseconds, or null if no run is active. */
      deadlineMs: number | null;
      /** Server timestamp in ISO 8601 format. */
      serverTime: string;
      /** Metrics per source node; only nodes that have sent packets are present. */
      nodes: Partial<Record<NodeName, NodeMetrics>>;
    }
  | {
      type: 'alert';
      /** ID of the run in which the violation occurred. */
      runId: string;
      /** Source node that produced the violating packet. */
      sourceNode: NodeName;
      /** Sequence number of the violating packet. */
      sequenceNumber: number;
      /** Measured delay of the violating packet (ms). */
      delayMs: number;
      /** Deadline that was exceeded (ms). */
      deadlineMs: number;
      /** Detection timestamp in ISO 8601 format. */
      detectedAt: string;
    };

/** Deadline violation record matching the deadline_violations table (camelCase). */
export interface ViolationRecord {
  id: string;
  runId: string;
  sourceNode: NodeName;
  sequenceNumber: number;
  delayMs: number;
  deadlineMs: number;
  detectedAt: string; // ISO 8601 timestamp
}

/** Internal time offset calibrated against Redis TIME (milliseconds). */
let timeOffsetMs = 0;

/**
 * Sets the time offset used by nowMs(). Call this once at startup after calibrating
 * against Redis TIME: offsetMs = Redis_time_ms - local_nowMs().
 * @param offsetMs - Milliseconds to add to the local monotonic clock
 */
export function setTimeOffset(offsetMs: number): void {
  timeOffsetMs = offsetMs;
}

/**
 * Current time in milliseconds from the monotonic system clock shared by all processes
 * on the same Linux kernel (all Docker containers of the stand), adjusted by the
 * calibrated offset. It is not a UNIX wall-clock time and must not be compared with
 * timestamps from the Windows/macOS host.
 */
export const nowMs = (): number => Number(process.hrtime.bigint()) / 1e6 + timeOffsetMs;
