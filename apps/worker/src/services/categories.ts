import { categoryCreateSchema, parsePartial, categoryUpdateSchema } from "@finance/shared";
import type { z } from "zod";
import { b2i, bool, type Db, type Param } from "../database/db";
import { AppError, mapDbError, notFound } from "../utils/errors";
import { newId } from "../utils/crypto";
import { auditStmt, type AuditCtx } from "./audit";

interface CatRow {
  id: string;
  parent_id: string | null;
  key: string | null;
  name: string;
  kind: "income" | "expense";
  icon: string;
  color: string;
  hidden: number;
  sort_order: number;
}

const dto = (r: CatRow) => ({
  id: r.id,
  parentId: r.parent_id,
  key: r.key,
  name: r.name,
  kind: r.kind,
  icon: r.icon,
  color: r.color,
  hidden: bool(r.hidden),
  sortOrder: r.sort_order,
});
export type CategoryDto = ReturnType<typeof dto>;

export async function listCategories(db: Db, userId: string, includeHidden = true): Promise<CategoryDto[]> {
  const rows = await db.all<CatRow>(
    `SELECT * FROM categories WHERE user_id = ? ${includeHidden ? "" : "AND hidden = 0"} ORDER BY kind, sort_order, name`,
    userId,
  );
  return rows.map(dto);
}

async function assertParent(
  db: Db,
  userId: string,
  parentId: string | null | undefined,
  kind: string,
  selfId?: string,
) {
  if (!parentId) return;
  if (parentId === selfId) throw new AppError("VALIDATION_ERROR", "Danh mục cha không hợp lệ.");
  const p = await db.first<{ kind: string; parent_id: string | null }>(
    `SELECT kind, parent_id FROM categories WHERE id = ? AND user_id = ?`,
    parentId,
    userId,
  );
  if (!p || p.kind !== kind) throw new AppError("VALIDATION_ERROR", "Danh mục cha không hợp lệ.");
  if (p.parent_id) throw new AppError("VALIDATION_ERROR", "Chỉ hỗ trợ danh mục con 1 cấp.");
}

export async function createCategory(db: Db, ctx: AuditCtx, raw: z.input<typeof categoryCreateSchema>) {
  const input = categoryCreateSchema.parse(raw);
  await assertParent(db, ctx.userId, input.parentId, input.kind);
  const id = newId();
  const now = Date.now();
  try {
    await db.batch([
      db.stmt(
        `INSERT INTO categories (id, user_id, parent_id, name, kind, icon, color, sort_order, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM categories WHERE user_id = ?), ?, ?)`,
        id,
        ctx.userId,
        input.parentId ?? null,
        input.name,
        input.kind,
        input.icon,
        input.color,
        ctx.userId,
        now,
        now,
      ),
      auditStmt(db, ctx, "create", "category", id, undefined, input),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  const r = await db.first<CatRow>(`SELECT * FROM categories WHERE id = ?`, id);
  return dto(r!);
}

export async function updateCategory(db: Db, ctx: AuditCtx, id: string, raw: z.input<typeof categoryUpdateSchema>) {
  const cur = await db.first<CatRow>(`SELECT * FROM categories WHERE id = ? AND user_id = ?`, id, ctx.userId);
  if (!cur) throw notFound("Không tìm thấy danh mục.");
  const input = parsePartial(categoryUpdateSchema, raw);
  if (input.parentId !== undefined) await assertParent(db, ctx.userId, input.parentId, cur.kind, id);
  if (
    input.parentId &&
    (await db.first(`SELECT 1 AS x FROM categories WHERE parent_id = ? AND user_id = ? LIMIT 1`, id, ctx.userId))
  ) {
    throw new AppError("VALIDATION_ERROR", "Danh mục đang có danh mục con nên không thể thành danh mục con.");
  }
  const sets: string[] = [];
  const params: Param[] = [];
  if (input.name !== undefined) {
    sets.push("name = ?");
    params.push(input.name);
  }
  if (input.icon !== undefined) {
    sets.push("icon = ?");
    params.push(input.icon);
  }
  if (input.color !== undefined) {
    sets.push("color = ?");
    params.push(input.color);
  }
  if (input.parentId !== undefined) {
    sets.push("parent_id = ?");
    params.push(input.parentId);
  }
  if (input.hidden !== undefined) {
    sets.push("hidden = ?");
    params.push(b2i(input.hidden));
  }
  if (!sets.length) return dto(cur);
  try {
    await db.batch([
      db.stmt(
        `UPDATE categories SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND user_id = ?`,
        ...params,
        Date.now(),
        id,
        ctx.userId,
      ),
      auditStmt(db, ctx, "update", "category", id, dto(cur), input),
    ]);
  } catch (e) {
    throw mapDbError(e) ?? e;
  }
  return dto((await db.first<CatRow>(`SELECT * FROM categories WHERE id = ?`, id))!);
}
