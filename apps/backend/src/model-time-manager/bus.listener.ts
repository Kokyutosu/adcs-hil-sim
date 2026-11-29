import Redis from 'ioredis';
import type { ControlMessage, NodeName, NodeMetrics, TelemetryPacket, TelemetryStreamMessage } from '@hil/shared';
import { nowMs, setTimeOffset } from '@hil/shared';
import { MetricsCalculator } from './metrics.calculator';
import { DeadlineMonitor } from './deadline.monitor';
import type { Database } from 'better-sqlite3';

const SENSORS_CHANNEL = 'hil:sensors';
const ADCS_CHANNEL = 'hil:adcs';
const CONTROL_CHANNEL = 'hil:control';

type EventMap = {
  'metrics-updated': [NodeMetrics & { sourceNode: NodeName }];
  'violation': [TelemetryStreamMessage & { type: 'alert' }];
};

/**
 * Simple typed EventEmitter for internal use.
 */
class TypedEventEmitter<T extends Record<string, unknown[]>> {
  private listeners = new Map<keyof T, Set<(...args: unknown[]) => void>>();

  on<K extends keyof T>(event: K, listener: (...args: T[K]) => void): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(listener as (...args: unknown[]) => void);
  }

  off<K extends keyof T>(event: K, listener: (...args: T[K]) => void): void {
    this.listeners.get(event)?.delete(listener as (...args: unknown[]) => void);
  }

  emit<K extends keyof T>(event: K, ...args: T[K]): void {
    this.listeners.get(event)?.forEach((listener) => {
      try {
        listener(...args);
      } catch (error) {
        console.error(`[BusListener] Event listener error for ${String(event)}:`, error);
      }
    });
  }
}

/**
 * Subscribes to Redis channels, processes telemetry packets and control messages,
 * computes metrics, detects deadline violations, and emits events.
 */
export class BusListener {
  private readonly subscriber: Redis;
  private readonly calculator: MetricsCalculator;
  private readonly monitor: DeadlineMonitor;
  private readonly emitter = new TypedEventEmitter<EventMap>();

  private activeRunId: string | null = null;
  private activeDeadlineMs: number | null = null;
  private shuttingDown = false;

  /**
   * Creates a new BusListener.
   * @param redisUrl - Redis connection URL
   * @param db - SQLite database connection for DeadlineMonitor
   */
  constructor(redisUrl: string, db: Database) {
    this.subscriber = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => (times > 3 ? null : Math.min(times * 100, 3000)),
    });

    this.calculator = new MetricsCalculator();
    this.monitor = new DeadlineMonitor(db);

    this.subscriber.on('error', (error) => {
      console.error('[BusListener] Redis subscriber error:', error.message);
    });

    this.subscriber.on('connect', () => {
      console.log('[BusListener] Connected to Redis');
    });
  }

  /**
   * Starts listening on all three channels.
   */
  async start(): Promise<void> {
    // Calibrate local monotonic clock against Redis TIME (shared across containers)
    const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
    const calibRedis = new Redis(redisUrl);
    try {
      const [redisSec, redisMicro] = await calibRedis.time();
      const redisTimeMs = redisSec * 1000 + Math.floor(redisMicro / 1000);
      const localNowMs = Number(process.hrtime.bigint()) / 1e6;
      const offsetMs = redisTimeMs - localNowMs;
      setTimeOffset(offsetMs);
      console.log(`[BusListener] Time calibrated: Redis=${redisTimeMs}ms, local=${localNowMs.toFixed(2)}ms, offset=${offsetMs.toFixed(2)}ms`);
    } catch (err) {
      console.warn('[BusListener] Time calibration failed, using local clock:', err);
    } finally {
      await calibRedis.quit();
    }

    await this.subscriber.subscribe(SENSORS_CHANNEL, ADCS_CHANNEL, CONTROL_CHANNEL);

    this.subscriber.on('message', (channel: string, message: string) => {
      const recvTimeMs = nowMs(); // Take receive time as the very first statement

      if (channel === CONTROL_CHANNEL) {
        this.handleControlMessage(message);
      } else if (channel === SENSORS_CHANNEL || channel === ADCS_CHANNEL) {
        this.handleTelemetryMessage(channel, message, recvTimeMs);
      }
    });

    console.log('[BusListener] Subscribed to hil:sensors, hil:adcs, hil:control');
  }

  /**
   * Stops the listener and closes the Redis connection.
   */
  async stop(): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    this.shuttingDown = true;

    await Promise.allSettled([
      this.subscriber.unsubscribe(SENSORS_CHANNEL, ADCS_CHANNEL, CONTROL_CHANNEL),
      this.subscriber.quit(),
    ]);

    console.log('[BusListener] Stopped');
  }

  /**
   * Returns the current metrics snapshot for all nodes.
   */
  getSnapshot(): Partial<Record<NodeName, NodeMetrics>> {
    return this.calculator.getSnapshot(nowMs());
  }

  /**
   * Returns the currently active run ID, or null if no run is active.
   */
  getActiveRunId(): string | null {
    return this.activeRunId;
  }

  /**
   * Returns the currently active deadline, or null if no run is active.
   */
  getActiveDeadlineMs(): number | null {
    return this.activeDeadlineMs;
  }

  /**
   * Subscribes to metrics-updated events.
   */
  onMetricsUpdated(listener: (metrics: NodeMetrics & { sourceNode: NodeName }) => void): void {
    this.emitter.on('metrics-updated', listener);
  }

  /**
   * Subscribes to violation events.
   */
  onViolation(listener: (alert: TelemetryStreamMessage & { type: 'alert' }) => void): void {
    this.emitter.on('violation', listener);
  }

  /**
   * Removes a metrics-updated listener.
   */
  offMetricsUpdated(listener: (metrics: NodeMetrics & { sourceNode: NodeName }) => void): void {
    this.emitter.off('metrics-updated', listener);
  }

  /**
   * Removes a violation listener.
   */
  offViolation(listener: (alert: TelemetryStreamMessage & { type: 'alert' }) => void): void {
    this.emitter.off('violation', listener);
  }

  private handleControlMessage(message: string): void {
    console.log('[BusListener] Received control message:', message);
    let control: ControlMessage;
    try {
      control = JSON.parse(message) as ControlMessage;
    } catch (error) {
      console.warn('[BusListener] Ignoring malformed control message:', error);
      return;
    }

    switch (control.type) {
      case 'run-started': {
        this.activeRunId = control.runId;
        this.activeDeadlineMs = control.deadlineMs;
        this.calculator.reset();
        console.log(`[BusListener] Run started: ${control.runId}, deadline: ${control.deadlineMs} ms`);
        break;
      }
      case 'run-stopped': {
        if (this.activeRunId === control.runId) {
          this.activeRunId = null;
          this.activeDeadlineMs = null;
          console.log(`[BusListener] Run stopped: ${control.runId}`);
        }
        break;
      }
      case 'inject-lag': {
        // Just log; the simulators handle this message
        console.log(`[BusListener] Inject-lag received: ${control.delayMs} ms for ${control.durationMs} ms`);
        break;
      }
    }
  }

  private handleTelemetryMessage(_channel: string, message: string, recvTimeMs: number): void {
    // Ignore packets when no run is active
    if (!this.activeRunId || !this.activeDeadlineMs) {
      return;
    }

    let packet: TelemetryPacket;
    try {
      packet = JSON.parse(message) as TelemetryPacket;
    } catch {
      console.warn('[BusListener] Ignoring malformed telemetry packet');
      return;
    }

    // Validate packet structure
    if (
      typeof packet.runId !== 'string' ||
      typeof packet.sequenceNumber !== 'number' ||
      !['sensor-sim', 'adcs-computer'].includes(packet.sourceNode) ||
      typeof packet.sentTimestampMs !== 'number'
    ) {
      console.warn('[BusListener] Ignoring telemetry packet with invalid structure');
      return;
    }

    // Ignore packets from a different run
    if (packet.runId !== this.activeRunId) {
      return;
    }

    // Update metrics
    const metrics = this.calculator.update(packet, recvTimeMs);

    // Check for deadline violation
    const violation = this.monitor.check(this.activeRunId, this.activeDeadlineMs, {
      sourceNode: packet.sourceNode,
      sequenceNumber: packet.sequenceNumber,
      delayMs: metrics.delayMs,
    });

    if (violation) {
      // Mark violation in calculator for deadlineStatus flicker prevention
      this.calculator.markViolation(packet.sourceNode, recvTimeMs);

      // Emit violation alert
      const alert: TelemetryStreamMessage & { type: 'alert' } = {
        type: 'alert',
        runId: violation.runId,
        sourceNode: violation.sourceNode,
        sequenceNumber: violation.sequenceNumber,
        delayMs: violation.delayMs,
        deadlineMs: violation.deadlineMs,
        detectedAt: violation.detectedAt,
      };
      this.emitter.emit('violation', alert);
    }

    // Emit updated metrics
    this.emitter.emit('metrics-updated', { ...metrics, sourceNode: packet.sourceNode });
  }
}