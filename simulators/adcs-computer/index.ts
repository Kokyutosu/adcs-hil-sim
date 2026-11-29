import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { nowMs, setTimeOffset, TelemetryPacket } from '@hil/shared';

const SENSORS_CHANNEL = 'hil:sensors';
const ADCS_CHANNEL = 'hil:adcs';
const PROPORTIONAL_GAIN = 0.5;

const runId = process.env.RUN_ID ?? '';
if (runId === '') {
  console.error('[adcs-computer] RUN_ID environment variable is required');
  process.exit(1);
}

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

const publisher = new Redis(redisUrl);
const subscriber = new Redis(redisUrl);

let sequenceNumber = 0;
let shuttingDown = false;

publisher.on('error', (error: Error) => {
  console.error(`[adcs-computer] Redis publisher error: ${error.message}`);
});
subscriber.on('error', (error: Error) => {
  console.error(`[adcs-computer] Redis subscriber error: ${error.message}`);
});

/** Computes the proportional control reply and publishes it to the ADCS channel. */
async function handleSensorPacket(message: string): Promise<void> {
  let sensorPacket: TelemetryPacket;
  try {
    sensorPacket = JSON.parse(message) as TelemetryPacket;
  } catch {
    console.error('[adcs-computer] Ignoring malformed sensor packet');
    return;
  }

  if (sensorPacket.runId !== runId) {
    return;
  }
  if (sensorPacket.sourceNode !== 'sensor-sim') {
    return;
  }

  const reply: TelemetryPacket = {
    packetId: randomUUID(),
    runId,
    sequenceNumber: sequenceNumber++,
    sourceNode: 'adcs-computer',
    targetNode: 'sensor-sim',
    sentTimestampMs: nowMs(),
    payload: {
      roll: -PROPORTIONAL_GAIN * sensorPacket.payload.roll,
      pitch: -PROPORTIONAL_GAIN * sensorPacket.payload.pitch,
      yaw: -PROPORTIONAL_GAIN * sensorPacket.payload.yaw,
    },
  };

  await publisher.publish(ADCS_CHANNEL, JSON.stringify(reply));
}

/** Stops the subscriber and closes both Redis connections before exiting. */
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[adcs-computer] Received ${signal}, shutting down`);

  await Promise.allSettled([publisher.quit(), subscriber.quit()]);
  process.exit(0);
}

/** Subscribes to sensor telemetry and starts replying with control commands. */
async function main(): Promise<void> {
  // Calibrate local monotonic clock against Redis TIME (shared across containers)
  const calibRedis = new Redis(redisUrl);
  try {
    const [redisSec, redisMicro] = await calibRedis.time();
    const redisTimeMs = redisSec * 1000 + Math.floor(redisMicro / 1000);
    const localNowMs = Number(process.hrtime.bigint()) / 1e6;
    const offsetMs = redisTimeMs - localNowMs;
    setTimeOffset(offsetMs);
    console.log(`[adcs-computer] Time calibrated: Redis=${redisTimeMs}ms, local=${localNowMs.toFixed(2)}ms, offset=${offsetMs.toFixed(2)}ms`);
  } catch (err) {
    console.warn('[adcs-computer] Time calibration failed, using local clock:', err);
  } finally {
    await calibRedis.quit();
  }

  await subscriber.subscribe(SENSORS_CHANNEL);
  subscriber.on('message', (channel: string, message: string) => {
    if (channel === SENSORS_CHANNEL) {
      void handleSensorPacket(message);
    }
  });

  console.log(
    `[adcs-computer] run ${runId} listening on ${SENSORS_CHANNEL} and replying on ${ADCS_CHANNEL}`,
  );
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

void main();
