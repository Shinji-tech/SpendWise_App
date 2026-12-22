import { getDb } from "./db";
import { newId } from "./security";
import { ApiError } from "./http";
import { fail } from "./validation";
import { CATEGORY_ICON_KEYS, DEFAULT_CATEGORIES, type Category, type CategoryIconKey, type CategoryType } from "@/lib/data";

const MAX_CATEGORIES = 40;

type Row = { id: string; name: string; type: CategoryType; icon: CategoryIconKey };
const COLS = "id, name, type, icon";

/** The categories every new user starts with. */
export function createDefaultCategories(userId: string) {
  const stmt = getDb().prepare("INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) VALUES (?,?,?,?,?,?,?)");
  const now = Date.now();
  DEFAULT_CATEGORIES.forEach((c, i) => stmt.run(c.id, userId, c.name, c.type, c.icon, now + i, now + i));
}

/** Every query filters by user_id: one user can never see or change another's categories. */
export function listCategories(userId: string): Category[] {
  return getDb().prepare(`SELECT ${COLS} FROM categories WHERE user_id = ? ORDER BY created_at, id`).all(userId) as Row[];
}

export function getCategory(userId: string, id: string): Category | null {
  return (getDb().prepare(`SELECT ${COLS} FROM categories WHERE id = ? AND user_id = ?`).get(id, userId) as Row | undefined) ?? null;
}

/** Throws a field error unless the category is one of the user's and fits the transaction type. */
export function assertCategoryFits(userId: string, type: "income" | "expense", categoryId: string) {
  const c = getCategory(userId, categoryId);
  if (!c) fail({ category: "Choose one of your categories." });
  if (c.type !== type) fail({ category: type === "income" ? "Choose an income category." : "Choose an expense category." });
}

/** The category to use when a guess isn't one of the user's: "Other" if it still exists, else their first expense category. */
export function fallbackExpenseCategory(userId: string): string | null {
  if (getCategory(userId, "other")?.type === "expense") return "other";
  const r = getDb().prepare("SELECT id FROM categories WHERE user_id = ? AND type = 'expense' ORDER BY created_at, id LIMIT 1").get(userId) as { id: string } | undefined;
  return r?.id ?? null;
}

/* ---------- validation ---------- */

export type CategoryInput = { name: string; icon: CategoryIconKey };

function parseName(v: unknown, errors: Record<string, string>): string {
  const name = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!name) errors.name = "Enter a category name.";
  else if (name.length > 30) errors.name = "Keep the name under 30 characters.";
  return name;
}

function parseIcon(v: unknown, errors: Record<string, string>): CategoryIconKey {
  if (typeof v !== "string" || !(CATEGORY_ICON_KEYS as readonly string[]).includes(v)) errors.icon = "Choose an icon.";
  return v as CategoryIconKey;
}

export function parseNewCategory(body: Record<string, unknown>): CategoryInput & { type: CategoryType } {
  const errors: Record<string, string> = {};
  const name = parseName(body.name, errors);
  const icon = parseIcon(body.icon, errors);
  const type = body.type;
  if (type !== "expense" && type !== "income") errors.type = "Choose expense or income.";
  if (Object.keys(errors).length) fail(errors);
  return { name, icon, type: type as CategoryType };
}

export function parseCategoryEdit(body: Record<string, unknown>): CategoryInput {
  const errors: Record<string, string> = {};
  const name = parseName(body.name, errors);
  const icon = parseIcon(body.icon, errors);
  if (Object.keys(errors).length) fail(errors);
  return { name, icon };
}

function assertNameFree(userId: string, name: string, exceptId?: string) {
  const taken = getDb().prepare("SELECT id FROM categories WHERE user_id = ? AND name = ? COLLATE NOCASE").get(userId, name) as { id: string } | undefined;
  if (taken && taken.id !== exceptId) fail({ name: `You already have a category called ${name}.` });
}

/* ---------- create / edit ---------- */

export function createCategory(userId: string, input: CategoryInput & { type: CategoryType }): Category {
  const db = getDb();
  const count = (db.prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?").get(userId) as { n: number }).n;
  if (count >= MAX_CATEGORIES) fail({ name: `You can have up to ${MAX_CATEGORIES} categories. Merge some together first.` });
  assertNameFree(userId, input.name);
  const id = newId();
  const now = Date.now();
  db.prepare("INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) VALUES (?,?,?,?,?,?,?)").run(id, userId, input.name, input.type, input.icon, now, now);
  return getCategory(userId, id)!;
}

/** Name and icon can change. The type can't: it would silently turn expenses into income. */
export function updateCategory(userId: string, id: string, input: CategoryInput): Category {
  if (!getCategory(userId, id)) throw new ApiError(404, "Category not found.");
  assertNameFree(userId, input.name, id);
  getDb().prepare("UPDATE categories SET name = ?, icon = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(input.name, input.icon, Date.now(), id, userId);
  return getCategory(userId, id)!;
}

/* ---------- merge ---------- */

export type MergePreview = {
  from: Category;
  into: Category;
  confirmedCount: number;
  confirmedAmount: number;
  /** How many of the confirmed records are dated in the current month. */
  confirmedThisMonth: number;
  draftCount: number;
  /** Budgets: what happens to the monthly limits (expense categories only). */
  fromBudget: number | null;
  intoBudget: number | null;
  budgetOutcome: "none" | "moves" | "removed";
};

function resolveMerge(userId: string, fromId: unknown, intoId: unknown): { from: Category; into: Category } {
  const errors: Record<string, string> = {};
  const from = typeof fromId === "string" ? getCategory(userId, fromId) : null;
  const into = typeof intoId === "string" ? getCategory(userId, intoId) : null;
  if (!from) errors.from = "Choose the category to merge from.";
  if (!into) errors.into = "Choose the category to merge into.";
  else if (from && from.id === into.id) errors.into = "Choose a different category to merge into.";
  else if (from && from.type !== into.type) errors.into = `${from.name} is an ${from.type} category, so it can only merge into another ${from.type} category.`;
  if (Object.keys(errors).length) fail(errors);
  return { from: from!, into: into! };
}

function budgetLimit(userId: string, category: string): number | null {
  const r = getDb().prepare("SELECT limit_amount AS l FROM budgets WHERE user_id = ? AND category = ?").get(userId, category) as { l: number } | undefined;
  return r?.l ?? null;
}

/** What a merge would do, without doing it. `today` is YYYY-MM-DD from the caller's clock. */
export function previewMerge(userId: string, fromId: unknown, intoId: unknown, today: string): MergePreview {
  const { from, into } = resolveMerge(userId, fromId, intoId);
  const db = getDb();
  const conf = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS total,
              COALESCE(SUM(CASE WHEN substr(date,1,7) = ? THEN 1 ELSE 0 END),0) AS cur
         FROM transactions WHERE user_id = ? AND category = ? AND status = 'confirmed'`,
    )
    .get(today.slice(0, 7), userId, from.id) as { n: number; total: number; cur: number };
  const drafts = (db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND category = ? AND status <> 'confirmed'").get(userId, from.id) as { n: number }).n;
  const fromBudget = from.type === "expense" ? budgetLimit(userId, from.id) : null;
  const intoBudget = into.type === "expense" ? budgetLimit(userId, into.id) : null;
  const budgetOutcome = fromBudget === null ? "none" : intoBudget === null ? "moves" : "removed";
  return { from, into, confirmedCount: conf.n, confirmedAmount: conf.total, confirmedThisMonth: conf.cur, draftCount: drafts, fromBudget, intoBudget, budgetOutcome };
}

/**
 * Moves every record of `from` into `into`, then removes `from`.
 * Budgets: if only `from` had a limit it moves to `into`; if both had one, `into` keeps its own and the old one is dropped.
 * It all happens in one database transaction, so a merge either fully happens or not at all.
 */
export function mergeCategories(userId: string, fromId: unknown, intoId: unknown, today: string): MergePreview {
  const preview = previewMerge(userId, fromId, intoId, today);
  const db = getDb();
  db.transaction(() => {
    db.prepare("UPDATE transactions SET category = ?, updated_at = ? WHERE user_id = ? AND category = ?").run(preview.into.id, Date.now(), userId, preview.from.id);
    if (preview.budgetOutcome === "moves") db.prepare("UPDATE budgets SET category = ?, updated_at = ? WHERE user_id = ? AND category = ?").run(preview.into.id, Date.now(), userId, preview.from.id);
    else if (preview.budgetOutcome === "removed") db.prepare("DELETE FROM budgets WHERE user_id = ? AND category = ?").run(userId, preview.from.id);
    db.prepare("DELETE FROM categories WHERE id = ? AND user_id = ?").run(preview.from.id, userId);
  })();
  return preview;
}
