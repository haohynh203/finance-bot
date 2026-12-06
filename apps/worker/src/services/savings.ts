import {
  parsePartial,
  savingContributionSchema,
  savingGoalCreateSchema,
  savingGoalUpdateSchema,
  toLocalDate,
} from "@finance/shared";
import type { z } from "zod";
import type { Db, Param } from "../database/db";
import { AppError, mapDbError, notFound } from "../utils/errors";
import { newId } from "../utils/crypto";
import { auditStmt, type AuditCtx } from "./audit";

/**
 * Savings goals are an earmark ledger: contributions do NOT move wallet money, so savings are
 * never counted twice in total assets (assets = wallet balances only).
 */

interface GoalRow {
  id: string;
  name: string;
  target_amount: number;
  saved_amount: number;
  start_date: string;
  deadline: string | null;
  icon: string;
  color: string;
  note: string | null;
  status: string;
  created_at: number;
}

export function goalDto(g: GoalRow) {
  return {
    id: g.id,
    name: g.name,
    targetAmount: g.target_amount,
    savedAmount: g.saved_amount,
    remaining: Math.max(0, g.target_amount - g.saved_amount),
    percent: Math.round((g.saved_amount * 1000) / g.target_amount) / 10,
    startDate: g.start_date,
    deadline: g.deadline,
    icon: g.icon,
    color: g.color,
    note: g.note,
    status: g.status,
    createdAt: g.created_at,
  };
}
export type GoalDto = ReturnType<typeof goalDto>;

export async function listGoals(db: Db, userId: string, includeArchived = false) {
  const rows = await db.all<GoalRow>(
    `SELECT * FROM saving_goals WHERE user_id = ? ${includeArchived ? "" : "AND status <> 'archived'"} ORDER BY status, created_at`,
    userId,
  );
  return rows.map(goalDto);
}

export async function getGoal(db: Db, userId: string, id: string) {
  const r = await db.first<GoalRow>(`SELECT * FROM saving_goals WHERE id = ? AND user_id = ?`, id, userId);
  if (!r) throw notFound("Không tìm thấy mục tiêu.");
  return goalDto(r);
}

export async function createGoal(db: Db, ctx: AuditCtx, tz: string, raw: z.input<typeof savingGoalCreateSchema>) {
  const i = savingGoalCreateSchema.parse(raw);
  const id = newId();
  const now = Date.now();
  await db.batch([
    db.stmt(
      `INSERT INTO saving_goals (id, user_id, name, target_amount, start_date, deadline, icon, color, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      ctx.userId,
      i.name,
      i.targetAmount,
      i.startDate ?? toLocalDate(now, tz),
      i.deadline ?? null,
      i.icon,
      i.color,
      i.note ?? null,
      now,
      now,
    ),
    auditStmt(db, ctx, "create", "saving_goal", id, undefined, i),
  ]);
  return getGoal(db, ctx.userId, id);
}

export async function updateGoal(db: Db, ctx: AuditCtx, id: string, raw: z.input<typeof savingGoalUpdateSchema>) {
  const before = await getGoal(db, ctx.userId, id);
  const parsed = parsePartial(savingGoalUpdateSchema, raw);
  const cols: Record<string, string> = {
    name: "name",
    targetAmount: "target_amount",
    startDate: "start_date",
    deadline: "deadline",
    icon: "icon",
    color: "color",
    note: "note",
    status: "status",
  };
  const sets: string[] = [];
  const params: Param[] = [];
  for (const [k, col] of Object.entries(cols)) {
    const v = (parsed as Record<string, Param | undefined>)[k];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      params.push(v);
    }
  }
  if (sets.length) {
    await db.batch([
      db.stmt(
        `UPDATE saving_goals SET ${sets.join(", ")}, updated_at = ? WHERE id = ? AND user_id = ?`,
        ...params,
        Date.now(),
        id,
        ctx.userId,
      ),
      auditStmt(db, ctx, "update", "saving_goal", id, before, raw),
    ]);
  }
  return getGoal(db, ctx.userId, id);
}

export async function deleteGoal(db: Db, ctx: AuditCtx, id: string) {
  const before = await getGoal(db, ctx.userId, id);
  await db.batch([
    db.stmt(`DELETE FROM saving_goals WHERE id = ? AND user_id = ?`, id, ctx.userId),
    auditStmt(db, ctx, "delete", "saving_goal", id, before),
  ]);
}

export async function contribute(
  db: Db,
  ctx: AuditCtx,
  goalId: string,
  raw: z.input<typeof savingContributionSchema>,
  idempotencyKey?: string | null,
) {
  const input = savingContributionSchema.parse(raw);
  await getGoal(db, ctx.userId, goalId);
  if (idempotencyKey) {
    const dup = await db.first(
      `SELECT id FROM saving_contributions WHERE user_id = ? AND idempotency_key = ?`,
      ctx.userId,
      idempotencyKey,
    );
    if (dup) return getGoal(db, ctx.userId, goalId);
  }
  const signed = input.direction === "deposit" ? input.amount : -input.amount;
  const now = Date.now();
  try {
    await db.batch([
      db.stmt(
        `INSERT INTO saving_contributions (id, goal_id, user_id, amount, note, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        goalId,
        ctx.userId,
        signed,
        input.note ?? null,
        idempotencyKey ?? null,
        now,
      ),
      // CHECK (saved_amount >= 0) aborts the whole batch when over-withdrawing
      db.stmt(
        `UPDATE saving_goals SET saved_amount = saved_amount + ?1,
                 status = CASE WHEN status = 'archived' THEN status WHEN saved_amount + ?1 >= target_amount THEN 'completed' ELSE 'active' END, updated_at = ?2
               WHERE id = ?3 AND user_id = ?4`,
        signed,
        now,
        goalId,
        ctx.userId,
      ),
      auditStmt(db, ctx, input.direction, "saving_goal", goalId, undefined, input),
    ]);
  } catch (e) {
    const mapped = mapDbError(e);
    if (mapped?.code === "VALIDATION_ERROR" && input.direction === "withdraw")
      throw new AppError("INSUFFICIENT_BALANCE", "Số tiền rút vượt quá số đã tích lũy.");
    if (mapped?.code === "DUPLICATE") return getGoal(db, ctx.userId, goalId);
    throw mapped ?? e;
  }
  return getGoal(db, ctx.userId, goalId);
}

export async function contributions(db: Db, userId: string, goalId: string) {
  await getGoal(db, userId, goalId);
  return db.all<{ id: string; amount: number; note: string | null; createdAt: number }>(
    `SELECT id, amount, note, created_at AS createdAt FROM saving_contributions WHERE goal_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 100`,
    goalId,
    userId,
  );
}
