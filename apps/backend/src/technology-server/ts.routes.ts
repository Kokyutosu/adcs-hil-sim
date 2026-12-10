/**
 * REST routes of the Technology Server: image listing, experiment creation,
 * starting and stopping runs, and run history.
 */
import type { FastifyInstance } from 'fastify';
import type { Database } from 'better-sqlite3';
import { ExperimentService, ServiceError } from './experiment.service';
import { DockerManager, DockerUnavailableError } from './docker.manager';
import type {
  Experiment,
  Run,
  CreateExperimentRequest,
  ImageInfo,
  ActiveRun,
} from '@hil/shared';

/**
 * Registers all Technology Server routes.
 * Endpoints: images, experiments, runs, container orchestration.
 * Called once during server startup after plugins are registered.
 * @param app - Fastify instance to register routes on
 * @param db - Shared SQLite database connection
 */
export const registerTechnologyServer = async (
  app: FastifyInstance,
  db: Database,
): Promise<void> => {
  const docker = new DockerManager();
  const redisUrl = process.env.REDIS_URL ?? 'redis://hil-redis:6379';
  const service = new ExperimentService(db, docker, redisUrl);

  // Close Redis connection on server shutdown
  app.addHook('onClose', async () => {
    await service.close();
  });

  // Error handler for DockerUnavailableError -> HTTP 503 and ServiceError -> proper status code
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DockerUnavailableError) {
      return reply.status(503).send({
        error: 'Service Unavailable',
        message: error.message,
        statusCode: 503,
      });
    }
    if (error instanceof ServiceError) {
      return reply.status(error.statusCode).send({
        error: error.name,
        message: error.message,
        statusCode: error.statusCode,
      });
    }
    // Default error handling
    app.log.error(error);
    return reply.status(500).send({
      error: 'Internal Server Error',
      message: 'An unexpected error occurred',
      statusCode: 500,
    });
  });

  // GET /api/images
  app.get<{
    Reply: ImageInfo[];
  }>(
    '/api/images',
    {
      schema: {
        tags: ['Technology Server'],
        summary: 'List local Docker images for sensor and ADCS simulators',
        response: {
          200: {
            type: 'array',
            items: {
              type: 'object',
              required: ['repository', 'tag', 'id'],
              properties: {
                repository: { type: 'string' },
                tag: { type: 'string' },
                id: { type: 'string' },
              },
            },
          },
          503: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
        },
      },
    },
    async () => {
      return service.listImages();
    },
  );

  // GET /api/experiments
  app.get<{
    Reply: Experiment[];
  }>(
    '/api/experiments',
    {
      schema: {
        tags: ['Technology Server'],
        summary: 'List all experiment configurations',
        response: {
          200: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'name', 'sensorVersion', 'adcsVersion', 'deadlineMs', 'createdAt'],
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                sensorVersion: { type: 'string' },
                adcsVersion: { type: 'string' },
                deadlineMs: { type: 'number' },
                createdAt: { type: 'string' },
              },
            },
          },
        },
      },
    },
    async () => {
      return service.listExperiments();
    },
  );

  // POST /api/experiments
  app.post<{
    Body: CreateExperimentRequest;
    Reply: Experiment | { error: string; message: string; statusCode: number };
  }>(
    '/api/experiments',
    {
      schema: {
        tags: ['Technology Server'],
        summary: 'Create a new experiment configuration',
        body: {
          type: 'object',
          required: ['name', 'sensorVersion', 'adcsVersion', 'deadlineMs'],
          properties: {
            name: { type: 'string', minLength: 1 },
            sensorVersion: { type: 'string', minLength: 1 },
            adcsVersion: { type: 'string', minLength: 1 },
            deadlineMs: { type: 'integer', minimum: 1, maximum: 10000 },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['id', 'name', 'sensorVersion', 'adcsVersion', 'deadlineMs', 'createdAt'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              sensorVersion: { type: 'string' },
              adcsVersion: { type: 'string' },
              deadlineMs: { type: 'number' },
              createdAt: { type: 'string' },
            },
          },
          400: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        return await service.createExperiment(request.body);
      } catch (error) {
        if (error instanceof ServiceError) {
          return reply.status(error.statusCode).send({
            error: error.name,
            message: error.message,
            statusCode: error.statusCode,
          });
        }
        throw error;
      }
    },
  );

  // POST /api/experiments/:id/start
  app.post<{
    Params: { id: string };
    Reply: Run | { error: string; message: string; statusCode: number };
  }>(
    '/api/experiments/:id/start',
    {
      schema: {
        tags: ['Technology Server'],
        summary: 'Start a new run for the given experiment',
        params: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
        },
        response: {
          200: {
            type: 'object',
            required: [
              'id',
              'experimentId',
              'status',
              'startedAt',
              'stoppedAt',
              'sensorContainerId',
              'adcsContainerId',
              'violationCount',
            ],
            properties: {
              id: { type: 'string' },
              experimentId: { type: 'string' },
              status: { type: 'string', enum: ['running', 'stopped', 'failed'] },
              startedAt: { type: 'string' },
              stoppedAt: { type: ['string', 'null'] },
              sensorContainerId: { type: ['string', 'null'] },
              adcsContainerId: { type: ['string', 'null'] },
              violationCount: { type: 'number' },
            },
          },
          404: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
          409: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
          503: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        return await service.startRun(request.params.id);
      } catch (error) {
        if (error instanceof ServiceError) {
          return reply.status(error.statusCode).send({
            error: error.name,
            message: error.message,
            statusCode: error.statusCode,
          });
        }
        if (error instanceof DockerUnavailableError) {
          return reply.status(503).send({
            error: 'Service Unavailable',
            message: error.message,
            statusCode: 503,
          });
        }
        throw error;
      }
    },
  );

  // POST /api/runs/:id/stop
  app.post<{
    Params: { id: string };
    Reply: Run | { error: string; message: string; statusCode: number };
  }>(
    '/api/runs/:id/stop',
    {
      schema: {
        tags: ['Technology Server'],
        summary: 'Stop a running run',
        params: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string', format: 'uuid' },
          },
        },
        response: {
          200: {
            type: 'object',
            required: [
              'id',
              'experimentId',
              'status',
              'startedAt',
              'stoppedAt',
              'sensorContainerId',
              'adcsContainerId',
              'violationCount',
            ],
            properties: {
              id: { type: 'string' },
              experimentId: { type: 'string' },
              status: { type: 'string', enum: ['running', 'stopped', 'failed'] },
              startedAt: { type: 'string' },
              stoppedAt: { type: ['string', 'null'] },
              sensorContainerId: { type: ['string', 'null'] },
              adcsContainerId: { type: ['string', 'null'] },
              violationCount: { type: 'number' },
            },
          },
          404: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
          409: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
          503: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        return await service.stopRun(request.params.id);
      } catch (error) {
        if (error instanceof ServiceError) {
          return reply.status(error.statusCode).send({
            error: error.name,
            message: error.message,
            statusCode: error.statusCode,
          });
        }
        if (error instanceof DockerUnavailableError) {
          return reply.status(503).send({
            error: 'Service Unavailable',
            message: error.message,
            statusCode: 503,
          });
        }
        throw error;
      }
    },
  );

  // GET /api/runs
  app.get<{
    Reply: Array<Run & { experimentName: string }>;
  }>(
    '/api/runs',
    {
      schema: {
        tags: ['Technology Server'],
        summary: 'List all runs with experiment names, newest first',
        response: {
          200: {
            type: 'array',
            items: {
              type: 'object',
              required: [
                'id',
                'experimentId',
                'experimentName',
                'status',
                'startedAt',
                'stoppedAt',
                'sensorContainerId',
                'adcsContainerId',
                'violationCount',
              ],
              properties: {
                id: { type: 'string' },
                experimentId: { type: 'string' },
                experimentName: { type: 'string' },
                status: { type: 'string', enum: ['running', 'stopped', 'failed'] },
                startedAt: { type: 'string' },
                stoppedAt: { type: ['string', 'null'] },
                sensorContainerId: { type: ['string', 'null'] },
                adcsContainerId: { type: ['string', 'null'] },
                violationCount: { type: 'number' },
              },
            },
          },
        },
      },
    },
    async () => {
      return service.listRuns();
    },
  );

  // GET /api/runs/active
  app.get<{
    Reply: (ActiveRun | null) | { error: string; message: string; statusCode: number };
  }>(
    '/api/runs/active',
    {
      schema: {
        tags: ['Technology Server'],
        summary: 'Get the currently active run with real container statuses',
        response: {
          200: {
            anyOf: [
              {
                type: 'object',
                required: [
                  'id',
                  'experimentId',
                  'status',
                  'startedAt',
                  'stoppedAt',
                  'sensorContainerId',
                  'adcsContainerId',
                  'violationCount',
                  'containers',
                ],
                properties: {
                  id: { type: 'string' },
                  experimentId: { type: 'string' },
                  status: { type: 'string', enum: ['running', 'stopped', 'failed'] },
                  startedAt: { type: 'string' },
                  stoppedAt: { type: ['string', 'null'] },
                  sensorContainerId: { type: ['string', 'null'] },
                  adcsContainerId: { type: ['string', 'null'] },
                  violationCount: { type: 'number' },
                  containers: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['node', 'containerId', 'containerName', 'status'],
                      properties: {
                        node: { type: 'string', enum: ['sensor-sim', 'adcs-computer'] },
                        containerId: { type: 'string' },
                        containerName: { type: 'string' },
                        status: { type: 'string', enum: ['created', 'running', 'exited', 'unknown'] },
                      },
                    },
                  },
                },
              },
              { type: 'null' },
            ],
          },
          503: {
            type: 'object',
            properties: {
              error: { type: 'string' },
              message: { type: 'string' },
              statusCode: { type: 'number' },
            },
          },
        },
      },
    },
    async (_, reply) => {
      try {
        return await service.getActiveRun();
      } catch (error) {
        if (error instanceof DockerUnavailableError) {
          return reply.status(503).send({
            error: 'Service Unavailable',
            message: error.message,
            statusCode: 503,
          });
        }
        throw error;
      }
    },
  );
};