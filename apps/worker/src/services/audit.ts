import type { Db } from "../database/db";
import { newId } from "../utils/crypto";

export interface AuditCtx {
  userId: string;
  source: string;
  requestId?: string | null;
}

/** Build an audit statement so it can join the same atomic batch as the change itself. */
export function auditStmt(
  db: Db,
  ctx: AuditCtx,
  action: string,
  entity: string,
  entityId: string | null,
  before?: unknown,
  after?: unknown,
): D1PreparedStatement {
  return db.stmt(
    `INSERT INTO audit_logs (id, user_id, action, entity, entity_id, before_json, after_json, source, request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    newId(),
    ctx.userId,
    action,
    entity,
    entityId,
    before === undefined ? null : JSON.stringify(before),
    after === undefined ? null : JSON.stringify(after),
    ctx.source,
    ctx.requestId ?? null,
    Date.now(),
  );
}

export async function listAudit(db: Db, userId: string, entity: string, entityId: string) {
  const rows = await db.all<{
    id: string;
    action: string;
    before_json: string | null;
    after_json: string | null;
    source: string | null;
    created_at: number;
  }>(
    `SELECT id, action, before_json, after_json, source, created_at FROM audit_logs
     WHERE user_id = ? AND entity = ? AND entity_id = ? ORDER BY created_at DESC LIMIT 50`,
    userId,
    entity,
    entityId,
  );
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    source: r.source,
    createdAt: r.created_at,
    before: r.before_json ? JSON.parse(r.before_json) : null,
    after: r.after_json ? JSON.parse(r.after_json) : null,
  }));
}
