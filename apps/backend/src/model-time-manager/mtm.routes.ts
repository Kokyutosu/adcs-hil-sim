/**
 * Routes of the Model Time Manager: the live telemetry WebSocket, the recorded
 * violation history and the artificial lag injection endpoint.
 */
import type { FastifyInstance } from 'fastify';
import type { Database } from 'better-sqlite3';
import Redis from 'ioredis';
import { BusListener } from './bus.listener';
import type { ViolationRecord, ControlMessage, TelemetryStreamMessage } from '@hil/shared';

const CONTROL_CHANNEL = 'hil:control';
// Push every 150 ms: inside the required 100-200 ms range, cheaper than per-packet pushes.
const WS_PUSH_INTERVAL_MS = 150;

/** Body of POST /api/telemetry/inject-lag. */
interface InjectLagBody {
  delayMs: number;
  durationMs: number;
}

/** Query string of GET /api/telemetry/violations. */
interface ViolationsQuery {
  runId: string;
  limit?: number;
}

/**
 * Registers all Model Time Manager routes.
 * Endpoints: WebSocket telemetry stream, violations history, inject-lag.
 * Called once during server startup after plugins are registered.
 * Starts the BusListener and releases all resources on server close.
 * @param app - Fastify instance to register routes on
 * @param db - Shared SQLite database connection
 */
export const registerModelTimeManager = async (
  app: FastifyInstance,
  db: Database
): Promise<void> => {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

  // Create Redis publisher for control messages
  const publisher = new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => (times > 3 ? null : Math.min(times * 100, 3000)),
  });

  publisher.on('error', (error) => {
    console.error('[MTM Routes] Redis publisher error:', error.message);
  });

  // Create and start BusListener
  const busListener = new BusListener(redisUrl, db);
  await busListener.start();

  // WebSocket clients
  const wsClients = new Set<import('@fastify/websocket').WebSocket>();

  // Periodic metrics push
  let pushTimer: NodeJS.Timeout | undefined;

  const startPushTimer = (): void => {
    if (pushTimer) {
      return;
    }
    pushTimer = setInterval(() => {
      if (wsClients.size === 0) {
        return;
      }

      const snapshot = busListener.getSnapshot();
      const runId = busListener.getActiveRunId();
      const deadlineMs = busListener.getActiveDeadlineMs();

      const message: TelemetryStreamMessage = {
        type: 'metrics',
        runId,
        deadlineMs,
        serverTime: new Date().toISOString(),
        nodes: snapshot,
      };

      const payload = JSON.stringify(message);

      for (const client of wsClients) {
        if (client.readyState === 1) { // WebSocket.OPEN
          client.send(payload);
        }
      }
    }, WS_PUSH_INTERVAL_MS);
  };

  const stopPushTimer = (): void => {
    if (pushTimer) {
      clearInterval(pushTimer);
      pushTimer = undefined;
    }
  };

  // Subscribe to violation events for immediate alert push
  const onViolation = (alert: TelemetryStreamMessage & { type: 'alert' }): void => {
    const payload = JSON.stringify(alert);
    for (const client of wsClients) {
      if (client.readyState === 1) {
        client.send(payload);
      }
    }
  };

  busListener.onViolation(onViolation);

  // --- WebSocket /ws/telemetry ---
  app.register(async (fastify) => {
    fastify.get('/ws/telemetry', { websocket: true }, (socket, _req) => {
      wsClients.add(socket);
      startPushTimer();

      // Send the initial snapshot immediately so the UI shows data before the next tick.
      const snapshot = busListener.getSnapshot();
      const runId = busListener.getActiveRunId();
      const deadlineMs = busListener.getActiveDeadlineMs();
      const initialMessage: TelemetryStreamMessage = {
        type: 'metrics',
        runId,
        deadlineMs,
        serverTime: new Date().toISOString(),
        nodes: snapshot,
      };
      socket.send(JSON.stringify(initialMessage));

      socket.on('close', () => {
        wsClients.delete(socket);
        if (wsClients.size === 0) {
          stopPushTimer();
        }
      });

      socket.on('error', (error: Error) => {
        console.error('[MTM Routes] WebSocket error:', error.message);
        wsClients.delete(socket);
        if (wsClients.size === 0) {
          stopPushTimer();
        }
      });
    });
  });

  // --- GET /api/telemetry/violations ---
  app.get<{ Querystring: ViolationsQuery }>(
    '/api/telemetry/violations',
    {
      schema: {
        tags: ['Model Time Manager'],
        summary: 'Get recorded deadline violations for a run',
        querystring: {
          type: 'object',
          required: ['runId'],
          properties: {
            runId: { type: 'string', description: 'Run ID to filter violations' },
            limit: { type: 'integer', minimum: 1, maximum: 1000, default: 100, description: 'Maximum number of violations to return (newest first)' },
          },
        },
        response: {
          200: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'runId', 'sourceNode', 'sequenceNumber', 'delayMs', 'deadlineMs', 'detectedAt'],
              properties: {
                id: { type: 'string' },
                runId: { type: 'string' },
                sourceNode: { type: 'string', enum: ['sensor-sim', 'adcs-computer'] },
                sequenceNumber: { type: 'integer' },
                delayMs: { type: 'number' },
                deadlineMs: { type: 'integer' },
                detectedAt: { type: 'string', format: 'date-time' },
              },
            },
          },
          400: {
            type: 'object',
            required: ['error'],
            properties: { error: { type: 'string' } },
          },
        },
      },
    },
    async (request, reply) => {
      const { runId, limit = 100 } = request.query;

      if (!runId) {
        return reply.status(400).send({ error: 'runId query parameter is required' });
      }

      const stmt = db.prepare(`
        SELECT id, run_id AS runId, source_node AS sourceNode, sequence_number AS sequenceNumber,
               delay_ms AS delayMs, deadline_ms AS deadlineMs, detected_at AS detectedAt
        FROM deadline_violations
        WHERE run_id = ?
        ORDER BY detected_at DESC
        LIMIT ?
      `);

      const rows = stmt.all(runId, Math.min(limit, 1000)) as ViolationRecord[];
      return rows;
    },
  );

  // --- POST /api/telemetry/inject-lag ---
  app.post<{ Body: InjectLagBody }>(
    '/api/telemetry/inject-lag',
    {
      schema: {
        tags: ['Model Time Manager'],
        summary: 'Inject artificial network lag into the sensor simulator',
        body: {
          type: 'object',
          required: ['delayMs', 'durationMs'],
          properties: {
            delayMs: { type: 'integer', minimum: 1, maximum: 5000, description: 'Additional delay in milliseconds' },
            durationMs: { type: 'integer', minimum: 100, maximum: 30000, description: 'Duration of the lag injection in milliseconds' },
          },
        },
        response: {
          202: {
            type: 'object',
            required: ['accepted'],
            properties: { accepted: { type: 'boolean' } },
          },
          400: {
            type: 'object',
            required: ['error'],
            properties: { error: { type: 'string' } },
          },
          503: {
            type: 'object',
            required: ['error'],
            properties: { error: { type: 'string' } },
          },
        },
      },
    },
    async (request, reply) => {
      const { delayMs, durationMs } = request.body;

      if (!Number.isInteger(delayMs) || delayMs < 1 || delayMs > 5000) {
        return reply.status(400).send({ error: 'delayMs must be an integer between 1 and 5000' });
      }
      if (!Number.isInteger(durationMs) || durationMs < 100 || durationMs > 30000) {
        return reply.status(400).send({ error: 'durationMs must be an integer between 100 and 30000' });
      }

      const controlMessage: ControlMessage = {
        type: 'inject-lag',
        delayMs,
        durationMs,
      };

      try {
        await publisher.publish(CONTROL_CHANNEL, JSON.stringify(controlMessage));
      } catch (error: unknown) {
        console.error('[MTM Routes] Failed to publish inject-lag:', error);
        return reply.status(503).send({ error: 'Failed to publish control message to Redis' });
      }

      return reply.status(202).send({ accepted: true });
    },
  );

  // Cleanup on server close
  app.addHook('onClose', async () => {
    busListener.offViolation(onViolation);
    await busListener.stop();
    stopPushTimer();
    await publisher.quit();
    console.log('[MTM Routes] Cleanup complete');
  });
};