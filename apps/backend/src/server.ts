import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import { closeDatabase, getDatabase } from './database';
import { registerTechnologyServer } from './technology-server/ts.routes';
import { registerModelTimeManager } from './model-time-manager/mtm.routes';

/** Host and port the backend listens on inside its container. */
const HOST = '0.0.0.0';
const PORT = 3000;

/** JSON schema of the health check response, reused by Swagger. */
const healthResponseSchema = {
  type: 'object',
  required: ['status', 'time'],
  properties: {
    status: { type: 'string' },
    time: { type: 'string', description: 'Current server time in ISO 8601 format' },
  },
};

/**
 * Creates the Fastify instance with CORS, Swagger, Swagger UI at /docs,
 * WebSocket support and the platform health route.
 */
export const buildServer = async (): Promise<FastifyInstance> => {
  const app = Fastify({ logger: true });

  await app.register(cors, { origin: true });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'ADCS HIL Simulation Platform API',
        description: 'REST and WebSocket API of the ADCS HIL simulation stand',
        version: '0.1.0',
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  await app.register(websocket);

  app.get(
    '/api/health',
    {
      schema: {
        tags: ['System'],
        summary: 'Check that the backend is running',
        response: { 200: healthResponseSchema },
      },
    },
    async () => ({ status: 'ok', time: new Date().toISOString() }),
  );

  // Technology Server module
  await registerTechnologyServer(app, getDatabase());

  // Model Time Manager module
  await registerModelTimeManager(app, getDatabase());

  return app;
};

/**
 * Starts the backend, opens the database and installs handlers that shut the
 * server and the database down on SIGTERM and SIGINT.
 */
const main = async (): Promise<void> => {
  getDatabase();
  const app = await buildServer();
  await app.listen({ host: HOST, port: PORT });

  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    app.log.info({ signal }, 'Shutting down');
    await app.close();
    closeDatabase();
  };

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
};

main().catch((error: unknown) => {
  console.error('Failed to start the backend', error);
  process.exit(1);
});
