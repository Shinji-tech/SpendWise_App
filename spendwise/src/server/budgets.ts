import { getDb } from "./db";
import { newId } from "./security";
import { ApiError } from "./http";
import { fail } from "./validation";
import type { Budget, CategoryId } from "@/lib/data";

const BUDGET_CATEGORIES: CategoryId[] = ["food", "transport", "shopping", "utilities", "housing", "other"];
const LABEL: Record<string, string> = {
  food: "Food & drinks", transport: "Transport", shopping: "Shopping", utilities: "Utilities", housing: "Housing", other: "Other",
};
const MAX_LIMIT = 100_000_000_000;

type Row = { id: string; category: CategoryId; limit_amount: number };
const toBudget = (r: Row): Budget => ({ id: r.id, category: r.category, limit: r.limit_amount });

/** Every query filters by user_id: one user can never see or change another's budgets. */
export function listBudgets(userId: string): Budget[] {
  return (getDb().prepare("SELECT id, category, limit_amount FROM budgets WHERE user_id = ? ORDER BY created_at, id").all(userId) as Row[]).map(toBudget);
}

export function getBudget(userId: string, id: string): Budget | null {
  const r = getDb().prepare("SELECT id, category, limit_amount FROM budgets WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
  return r ? toBudget(r) : null;
}

export function parseLimit(v: unknown): number {
  const n = typeof v === "number" ? v : NaN;
  if (!Number.isInteger(n) || n <= 0) fail({ limit: "Enter a monthly limit greater than 0." });
  if (n > MAX_LIMIT) fail({ limit: "That limit is too large." });
  return n;
}

export function parseCategory(v: unknown): CategoryId {
  if (typeof v !== "string" || !BUDGET_CATEGORIES.includes(v as CategoryId)) fail({ category: "Choose a category." });
  return v as CategoryId;
}

export function createBudget(userId: string, category: CategoryId, limit: number): Budget {
  const db = getDb();
  if (db.prepare("SELECT 1 FROM budgets WHERE user_id = ? AND category = ?").get(userId, category)) {
    fail({ category: `You already have a budget for ${LABEL[category] ?? category}. Edit it instead.` });
  }
  const id = newId();
  const now = Date.now();
  db.prepare("INSERT INTO budgets (id, user_id, category, limit_amount, created_at, updated_at) VALUES (?,?,?,?,?,?)").run(id, userId, category, limit, now, now);
  return { id, category, limit };
}

export function updateBudgetLimit(userId: string, id: string, limit: number): Budget {
  const res = getDb().prepare("UPDATE budgets SET limit_amount = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(limit, Date.now(), id, userId);
  if (!res.changes) throw new ApiError(404, "Budget not found.");
  return getBudget(userId, id)!;
}

export function deleteBudget(userId: string, id: string): void {
  const res = getDb().prepare("DELETE FROM budgets WHERE id = ? AND user_id = ?").run(id, userId);
  if (!res.changes) throw new ApiError(404, "Budget not found.");
}
