import type { FastifyInstance } from 'fastify';
import type { Database } from 'better-sqlite3';

/**
 * Registers all Model Time Manager routes.
 * Endpoints: WebSocket telemetry stream, violations history, inject-lag.
 * Called once during server startup after plugins are registered.
 * @param app - Fastify instance to register routes on
 * @param db - Shared SQLite database connection
 */
export const registerModelTimeManager = async (
  _app: FastifyInstance,
  _db: Database
): Promise<void> => {
  // Model Time Manager routes will be implemented here
};