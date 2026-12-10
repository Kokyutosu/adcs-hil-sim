/**
 * Deadline checking and persistence for the Model Time Manager: records each
 * exceeded delay in deadline_violations and increments the run counter.
 */
import type { Database } from 'better-sqlite3';
import type { NodeName, ViolationRecord } from '@hil/shared';

/**
 * Monitors deadline violations and persists them to the database.
 * Also updates the run's violation_count.
 */
export class DeadlineMonitor {
  private readonly insertViolationStmt;
  private readonly updateRunViolationCountStmt;
  private readonly log: (level: 'warn' | 'error', message: string, meta?: unknown) => void;

  /**
   * Creates a new DeadlineMonitor.
   * @param db - SQLite database connection
   * @param log - Optional logger function (defaults to console.warn/console.error)
   */
  constructor(
    db: Database,
    log?: (level: 'warn' | 'error', message: string, meta?: unknown) => void,
  ) {
    this.insertViolationStmt = db.prepare(`
      INSERT INTO deadline_violations (id, run_id, source_node, sequence_number, delay_ms, deadline_ms, detected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    this.updateRunViolationCountStmt = db.prepare(`
      UPDATE runs SET violation_count = violation_count + 1 WHERE id = ?
    `);

    this.log = log ?? ((level, message, meta) => {
      const prefix = level === 'warn' ? '[DeadlineMonitor] WARN' : '[DeadlineMonitor] ERROR';
      if (meta !== undefined) {
        console[level](`${prefix}: ${message}`, meta);
      } else {
        console[level](`${prefix}: ${message}`);
      }
    });
  }

  /**
   * Checks if the given delay exceeds the deadline. If it does, records the violation.
   * @param runId - ID of the active run
   * @param deadlineMs - Deadline in milliseconds
   * @param result - Object containing the packet info and computed delay
   * @returns ViolationRecord if a violation occurred, null otherwise
   */
  check(
    runId: string,
    deadlineMs: number,
    result: {
      sourceNode: NodeName;
      sequenceNumber: number;
      delayMs: number;
    },
  ): ViolationRecord | null {
    if (result.delayMs <= deadlineMs) {
      return null;
    }

    const violation: ViolationRecord = {
      id: crypto.randomUUID(),
      runId,
      sourceNode: result.sourceNode,
      sequenceNumber: result.sequenceNumber,
      delayMs: result.delayMs,
      deadlineMs,
      detectedAt: new Date().toISOString(),
    };

    try {
      this.insertViolationStmt.run(
        violation.id,
        violation.runId,
        violation.sourceNode,
        violation.sequenceNumber,
        violation.delayMs,
        violation.deadlineMs,
        violation.detectedAt,
      );
    } catch (error) {
      this.log('warn', 'Failed to insert deadline violation', { runId, error: String(error) });
      // Continue without crashing so a database error does not stop the live stream.
    }

    try {
      const updateResult = this.updateRunViolationCountStmt.run(runId);
      if (updateResult.changes === 0) {
        this.log('warn', 'Run not found when updating violation count', { runId });
      }
    } catch (error) {
      this.log('warn', 'Failed to update run violation count', { runId, error: String(error) });
      // Continue without crashing; the violation was already returned to the caller.
    }

    return violation;
  }
}