/**
 * Sensor simulator: publishes a random-walk attitude packet to hil:sensors
 * every 100 ms, with optional heavy filter, artificial delay and injected lag.
 */
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { ControlMessage, nowMs, TelemetryPacket } from '@hil/shared';

const SENSORS_CHANNEL = 'hil:sensors';
const CONTROL_CHANNEL = 'hil:control';
const PUBLISH_INTERVAL_MS = 100;

/** Reads a non-negative numeric environment variable, falling back when unset or invalid. */
function readNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const runId = process.env.RUN_ID ?? '';
if (runId === '') {
  console.error('[sensor-sim] RUN_ID environment variable is required');
  process.exit(1);
}

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const heavyFilterMs = readNumberEnv('HEAVY_FILTER_MS', 0);
const baseArtificialDelayMs = readNumberEnv('ARTIFICIAL_DELAY_MS', 0);

const publisher = new Redis(redisUrl);
const subscriber = new Redis(redisUrl);

let sequenceNumber = 0;
let artificialDelayMs = baseArtificialDelayMs;
let publishTimer: NodeJS.Timeout | undefined;
let shuttingDown = false;

const attitude = { roll: 0, pitch: 0, yaw: 0 };

publisher.on('error', (error: Error) => {
  console.error(`[sensor-sim] Redis publisher error: ${error.message}`);
});
subscriber.on('error', (error: Error) => {
  console.error(`[sensor-sim] Redis subscriber error: ${error.message}`);
});

/** Blocks the event loop for the given duration to emulate an expensive filter step. */
function busyWait(ms: number): void {
  const end = nowMs() + ms;
  while (nowMs() < end) {
    // Intentionally empty: the busy-wait itself is the simulated work.
  }
}

/** Resolves after the given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Advances the attitude by a small random step and returns the new angles in degrees. */
function nextAttitude(): { roll: number; pitch: number; yaw: number } {
  const step = (): number => (Math.random() - 0.5) * 2;
  attitude.roll += step();
  attitude.pitch += step();
  attitude.yaw += step();
  return { ...attitude };
}

/** Adds a temporary delay on top of the configured artificial delay and removes it later. */
function applyInjectLag(delayMs: number, durationMs: number): void {
  artificialDelayMs += delayMs;
  setTimeout(() => {
    artificialDelayMs = Math.max(0, artificialDelayMs - delayMs);
  }, durationMs);
}

/** Builds one telemetry packet, applies the simulated delays, and publishes it. */
async function publishPacket(): Promise<void> {
  const packet: TelemetryPacket = {
    packetId: randomUUID(),
    runId,
    sequenceNumber: sequenceNumber++,
    sourceNode: 'sensor-sim',
    targetNode: 'adcs-computer',
    sentTimestampMs: nowMs(),
    payload: nextAttitude(),
  };

  // The timestamp is taken first; the heavy filter and artificial delay must
  // show up as latency, so they are applied only after sentTimestampMs is set.
  if (heavyFilterMs > 0) {
    busyWait(heavyFilterMs);
  }
  const currentDelayMs = artificialDelayMs;
  if (currentDelayMs > 0) {
    await sleep(currentDelayMs);
  }

  await publisher.publish(SENSORS_CHANNEL, JSON.stringify(packet));
}

/** Parses a control message and reacts to lag injection requests. */
function handleControlMessage(message: string): void {
  let control: ControlMessage;
  try {
    control = JSON.parse(message) as ControlMessage;
  } catch {
    console.error('[sensor-sim] Ignoring malformed control message');
    return;
  }

  if (control.type === 'inject-lag') {
    applyInjectLag(control.delayMs, control.durationMs);
    console.log(
      `[sensor-sim] Injected ${control.delayMs} ms lag for ${control.durationMs} ms`,
    );
  }
}

/** Stops publishing and closes both Redis connections before exiting. */
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[sensor-sim] Received ${signal}, shutting down`);

  if (publishTimer) {
    clearInterval(publishTimer);
    publishTimer = undefined;
  }

  await Promise.allSettled([publisher.quit(), subscriber.quit()]);
  process.exit(0);
}

/** Subscribes to the control channel and starts the 100 ms publishing loop. */
async function main(): Promise<void> {
  await subscriber.subscribe(CONTROL_CHANNEL);
  subscriber.on('message', (channel: string, message: string) => {
    if (channel === CONTROL_CHANNEL) {
      handleControlMessage(message);
    }
  });

  publishTimer = setInterval(() => {
    void publishPacket();
  }, PUBLISH_INTERVAL_MS);

  console.log(
    `[sensor-sim] run ${runId} publishing to ${SENSORS_CHANNEL} every ${PUBLISH_INTERVAL_MS} ms ` +
      `(heavy filter ${heavyFilterMs} ms, artificial delay ${baseArtificialDelayMs} ms)`,
  );
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

void main();
