import type { DatabaseSync } from "node:sqlite";

/** Local host diagnostics only. No body, grant, path or session log is copied. */
export function installStopDiagnostics(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS cordis_task_stops (
    command_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, task_id TEXT NOT NULL,
    host_id TEXT NOT NULL, session_id TEXT NOT NULL, cause TEXT NOT NULL,
    first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    ended INTEGER NOT NULL DEFAULT 0, released INTEGER NOT NULL DEFAULT 0
  ) STRICT`);
}

/** Called inside the tombstone transaction so a crash before inspecting the driver stays unknown. */
export function rememberStop(db: DatabaseSync, hostId: string, sessionId: string, cause: string, at: number, managed: boolean): void {
  db.prepare(`INSERT INTO cordis_task_stops(command_id,request_id,task_id,host_id,session_id,cause,first_at,last_at)
    SELECT command_id,request_id,task_id,?,session_id,?,?,? FROM cordis_task_ops
    WHERE session_id=? AND (closed=0 ${managed ? `OR command_id IN (
      SELECT command_id FROM cordis_task_claims WHERE state='held')` : ""})
    ON CONFLICT(command_id) DO NOTHING`).run(hostId, cause, at, at, sessionId);
}

export function stopDiagnostics(db: DatabaseSync) {
  const rows = db.prepare(`SELECT command_id AS commandId, request_id AS requestId, task_id AS taskId,
    host_id AS hostId, session_id AS sessionId, cause, first_at AS firstAt, last_at AS lastAt, attempts,
    ended, released FROM cordis_task_stops ORDER BY first_at,session_id,rowid`).all() as Array<{
      commandId: string; requestId: string; taskId: string; hostId: string; sessionId: string;
      cause: string; firstAt: number; lastAt: number; attempts: number; ended: number; released: number;
    }>;
  return rows.map(({ ended, released, ...row }) => ({
    ...row, possiblyRunning: !ended, descendantsUnknown: !released, releaseReady: !!released, released: !!released,
  }));
}
