import { db } from "./db";
import { newId } from "./security";
import { ApiError } from "./http";
import { fail } from "./validation";
import { getCategory } from "./categories";
import type { Budget, CategoryId } from "@/lib/data";

const MAX_LIMIT = 100_000_000_000;

type Row = { id: string; category: CategoryId; limit_amount: number };
const toBudget = (r: Row): Budget => ({ id: r.id, category: r.category, limit: r.limit_amount });

/** Every query filters by user_id: one user can never see or change another's budgets. */
export async function listBudgets(userId: string): Promise<Budget[]> {
  return (await db.all<Row>("SELECT id, category, limit_amount FROM budgets WHERE user_id = ? ORDER BY created_at, id", [userId])).map(toBudget);
}

export async function getBudget(userId: string, id: string): Promise<Budget | null> {
  const r = await db.get<Row>("SELECT id, category, limit_amount FROM budgets WHERE id = ? AND user_id = ?", [id, userId]);
  return r ? toBudget(r) : null;
}

export function parseLimit(v: unknown): number {
  const n = typeof v === "number" ? v : NaN;
  if (!Number.isInteger(n) || n <= 0) fail({ limit: "Enter a monthly limit greater than 0." });
  if (n > MAX_LIMIT) fail({ limit: "That limit is too large." });
  return n;
}

/** The category must be one of this user's expense categories (income can't be budgeted). */
export async function parseCategory(userId: string, v: unknown): Promise<CategoryId> {
  const c = typeof v === "string" ? await getCategory(userId, v) : null;
  if (!c || c.type !== "expense") fail({ category: "Choose an expense category." });
  return v as CategoryId;
}

export async function createBudget(userId: string, category: CategoryId, limit: number): Promise<Budget> {
  if (await db.get("SELECT 1 AS x FROM budgets WHERE user_id = ? AND category = ?", [userId, category])) {
    fail({ category: `You already have a budget for ${(await getCategory(userId, category))?.name ?? "that category"}. Edit it instead.` });
  }
  const id = newId();
  const now = Date.now();
  await db.run("INSERT INTO budgets (id, user_id, category, limit_amount, created_at, updated_at) VALUES (?,?,?,?,?,?)", [id, userId, category, limit, now, now]);
  return { id, category, limit };
}

export async function updateBudgetLimit(userId: string, id: string, limit: number): Promise<Budget> {
  const res = await db.run("UPDATE budgets SET limit_amount = ?, updated_at = ? WHERE id = ? AND user_id = ?", [limit, Date.now(), id, userId]);
  if (!res.changes) throw new ApiError(404, "Budget not found.");
  return (await getBudget(userId, id))!;
}

export async function deleteBudget(userId: string, id: string): Promise<void> {
  const res = await db.run("DELETE FROM budgets WHERE id = ? AND user_id = ?", [id, userId]);
  if (!res.changes) throw new ApiError(404, "Budget not found.");
}
