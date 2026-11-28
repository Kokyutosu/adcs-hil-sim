import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/** Database file used when the DB_PATH environment variable is not set. */
const DEFAULT_DB_PATH = './hil_platform.db';

/**
 * Schema of the platform database. Every statement is idempotent so that the
 * file can be created on startup and reopened on later starts.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS experiments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sensor_version TEXT NOT NULL,
  adcs_version TEXT NOT NULL,
  deadline_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL REFERENCES experiments(id),
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  stopped_at TEXT,
  sensor_container_id TEXT,
  adcs_container_id TEXT,
  violation_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS deadline_violations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  source_node TEXT NOT NULL,
  sequence_number INTEGER NOT NULL,
  delay_ms REAL NOT NULL,
  deadline_ms INTEGER NOT NULL,
  detected_at TEXT NOT NULL
);
`;

let connection: Database.Database | null = null;

/**
 * Opens the SQLite database file selected by DB_PATH and creates the platform
 * tables if they do not exist. The connection is created once and reused by
 * every caller.
 */
export const getDatabase = (): Database.Database => {
  if (connection) {
    return connection;
  }

  const dbPath = path.resolve(process.env.DB_PATH ?? DEFAULT_DB_PATH);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  connection = new Database(dbPath);
  connection.pragma('foreign_keys = ON');
  connection.exec(SCHEMA);

  return connection;
};

/**
 * Closes the shared database connection so the process can exit cleanly.
 */
export const closeDatabase = (): void => {
  if (!connection) {
    return;
  }

  connection.close();
  connection = null;
};
