/**
 * Pure metrics logic of the Model Time Manager: delay, jitter, moving averages
 * and lost packet counts per source node.
 */
import type { NodeName, NodeMetrics, TelemetryPacket } from '@hil/shared';

/**
 * Window length for the moving averages. 50 packets is about 5 s at the
 * 100 ms sensor rate: long enough to smooth noise while still reacting.
 */
const MOVING_AVG_WINDOW = 50;

/** Internal state kept per source node. */
interface NodeState {
  lastDelayMs: number | null;
  delayWindow: number[];    // last up to 50 delays
  jitterWindow: number[];   // last up to 50 jitters
  packetCount: number;
  lostCount: number;
  lastSequenceNumber: number | null;
  lastViolationTimeMs: number | null;
}

/**
 * Pure logic class that computes delay, jitter, running averages and lost packet
 * counts per source node. No I/O, no external dependencies.
 */
export class MetricsCalculator {
  private readonly states = new Map<NodeName, NodeState>();

  /**
   * Creates a new calculator with empty state for both known nodes.
   */
  constructor() {
    this.reset();
  }

  /**
   * Resets all internal state for all nodes.
   */
  reset(): void {
    this.states.clear();
    for (const node of ['sensor-sim', 'adcs-computer'] as NodeName[]) {
      this.states.set(node, {
        lastDelayMs: null,
        delayWindow: [],
        jitterWindow: [],
        packetCount: 0,
        lostCount: 0,
        lastSequenceNumber: null,
        lastViolationTimeMs: null,
      });
    }
  }

  /**
   * Updates metrics for the given packet using the provided receive time.
   * @param packet - The received telemetry packet
   * @param recvTimeMs - Receive time from nowMs() (monotonic clock)
   * @returns The computed metrics for this packet's source node
   */
  update(packet: TelemetryPacket, recvTimeMs: number): NodeMetrics {
    const state = this.states.get(packet.sourceNode);
    if (!state) {
      throw new Error(`Unknown source node: ${packet.sourceNode}`);
    }

    // Compute delay D_i = t_recv - t_send
    const delayMs = recvTimeMs - packet.sentTimestampMs;

    // Compute jitter J_i = |D_i - D_(i-1)|
    let jitterMs = 0;
    if (state.lastDelayMs !== null) {
      jitterMs = Math.abs(delayMs - state.lastDelayMs);
    }

    // Detect lost packets from sequence number gaps (ignore out-of-order/duplicates)
    let newlyLost = 0;
    if (state.lastSequenceNumber !== null) {
      const expectedNext = state.lastSequenceNumber + 1;
      if (packet.sequenceNumber > expectedNext) {
        newlyLost = packet.sequenceNumber - expectedNext;
      }
    }

    // Update moving windows (max 50 packets)
    state.delayWindow.push(delayMs);
    if (state.delayWindow.length > MOVING_AVG_WINDOW) {
      state.delayWindow.shift();
    }
    state.jitterWindow.push(jitterMs);
    if (state.jitterWindow.length > MOVING_AVG_WINDOW) {
      state.jitterWindow.shift();
    }

    state.packetCount += 1;
    state.lostCount += newlyLost;
    state.lastSequenceNumber = packet.sequenceNumber;
    state.lastDelayMs = delayMs;

    // Determine deadline status (VIOLATION if a violation happened within last 2 seconds).
    // The window keeps the flag visible briefly instead of flickering between packets.
    const now = recvTimeMs;
    const deadlineStatus: 'OK' | 'VIOLATION' =
      state.lastViolationTimeMs !== null && now - state.lastViolationTimeMs <= 2000
        ? 'VIOLATION'
        : 'OK';

    const avgDelayMs = state.delayWindow.length > 0
      ? state.delayWindow.reduce((a, b) => a + b, 0) / state.delayWindow.length
      : 0;
    const avgJitterMs = state.jitterWindow.length > 0
      ? state.jitterWindow.reduce((a, b) => a + b, 0) / state.jitterWindow.length
      : 0;

    return {
      delayMs,
      jitterMs,
      avgDelayMs,
      avgJitterMs,
      packetCount: state.packetCount,
      lostCount: state.lostCount,
      lastSequenceNumber: state.lastSequenceNumber,
      deadlineStatus,
    };
  }

  /**
   * Marks a deadline violation for the given node at the given time.
   * This affects the deadlineStatus returned by subsequent update() calls.
   * @param sourceNode - The node that violated the deadline
   * @param violationTimeMs - Time of the violation from nowMs()
   */
  markViolation(sourceNode: NodeName, violationTimeMs: number): void {
    const state = this.states.get(sourceNode);
    if (state) {
      state.lastViolationTimeMs = violationTimeMs;
    }
  }

  /**
   * Returns the current metrics snapshot for all nodes without updating anything.
   * @param nowMs - Current time from the monotonic clock (use nowMs() from @hil/shared)
   * @returns Metrics for every node that has already received at least one packet.
   */
  getSnapshot(nowMs: number): Partial<Record<NodeName, NodeMetrics>> {
    const snapshot: Partial<Record<NodeName, NodeMetrics>> = {};

    for (const [node, state] of this.states) {
      if (state.packetCount === 0) {
        continue; // No packets received yet for this node
      }

      const deadlineStatus: 'OK' | 'VIOLATION' =
        state.lastViolationTimeMs !== null && nowMs - state.lastViolationTimeMs <= 2000
          ? 'VIOLATION'
          : 'OK';

      const avgDelayMs = state.delayWindow.length > 0
        ? state.delayWindow.reduce((a, b) => a + b, 0) / state.delayWindow.length
        : 0;
      const avgJitterMs = state.jitterWindow.length > 0
        ? state.jitterWindow.reduce((a, b) => a + b, 0) / state.jitterWindow.length
        : 0;

      snapshot[node] = {
        delayMs: state.lastDelayMs ?? 0,
        jitterMs: state.jitterWindow[state.jitterWindow.length - 1] ?? 0,
        avgDelayMs,
        avgJitterMs,
        packetCount: state.packetCount,
        lostCount: state.lostCount,
        lastSequenceNumber: state.lastSequenceNumber ?? 0,
        deadlineStatus,
      };
    }

    return snapshot;
  }
}