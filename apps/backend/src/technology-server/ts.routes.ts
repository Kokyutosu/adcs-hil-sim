import type { FastifyInstance } from 'fastify';
import type { Database } from 'better-sqlite3';

/**
 * Registers all Technology Server routes.
 * Endpoints: images, experiments, runs, container orchestration.
 * Called once during server startup after plugins are registered.
 * @param app - Fastify instance to register routes on
 * @param db - Shared SQLite database connection
 */
export const registerTechnologyServer = async (
  _app: FastifyInstance,
  _db: Database
): Promise<void> => {
  // Technology Server routes will be implemented here
};