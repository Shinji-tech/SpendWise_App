import { db, transaction, type Db } from "./db";
import { newId } from "./security";
import { ApiError } from "./http";
import { fail } from "./validation";
import { CATEGORY_ICON_KEYS, DEFAULT_CATEGORIES, type Category, type CategoryIconKey, type CategoryType } from "@/lib/data";

const MAX_CATEGORIES = 40;

type Row = { id: string; name: string; type: CategoryType; icon: CategoryIconKey };
const COLS = "id, name, type, icon";

/** The categories every new user starts with. */
export async function createDefaultCategories(userId: string, q: Db = db) {
  const now = Date.now();
  for (const [i, c] of DEFAULT_CATEGORIES.entries()) {
    await q.run("INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", [c.id, userId, c.name, c.type, c.icon, now + i, now + i]);
  }
}

/** Every query filters by user_id: one user can never see or change another's categories. */
export function listCategories(userId: string, q: Db = db): Promise<Category[]> {
  return q.all<Row>(`SELECT ${COLS} FROM categories WHERE user_id = ? ORDER BY created_at, id`, [userId]);
}

export async function getCategory(userId: string, id: string, q: Db = db): Promise<Category | null> {
  return (await q.get<Row>(`SELECT ${COLS} FROM categories WHERE id = ? AND user_id = ?`, [id, userId])) ?? null;
}

/** Throws a field error unless the category is one of the user's and fits the transaction type. */
export async function assertCategoryFits(userId: string, type: "income" | "expense", categoryId: string, q: Db = db) {
  const c = await getCategory(userId, categoryId, q);
  if (!c) fail({ category: "Choose one of your categories." });
  if (c.type !== type) fail({ category: type === "income" ? "Choose an income category." : "Choose an expense category." });
}

/** The category to use when a guess isn't one of the user's: "Other" if it still exists, else their first expense category. */
export async function fallbackExpenseCategory(userId: string): Promise<string | null> {
  if ((await getCategory(userId, "other"))?.type === "expense") return "other";
  const r = await db.get<{ id: string }>("SELECT id FROM categories WHERE user_id = ? AND type = 'expense' ORDER BY created_at, id LIMIT 1", [userId]);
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

async function assertNameFree(userId: string, name: string, exceptId?: string) {
  const taken = await db.get<{ id: string }>("SELECT id FROM categories WHERE user_id = ? AND lower(name) = lower(?)", [userId, name]);
  if (taken && taken.id !== exceptId) fail({ name: `You already have a category called ${name}.` });
}

/* ---------- create / edit ---------- */

export async function createCategory(userId: string, input: CategoryInput & { type: CategoryType }): Promise<Category> {
  const count = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?", [userId]))!.n;
  if (count >= MAX_CATEGORIES) fail({ name: `You can have up to ${MAX_CATEGORIES} categories. Merge some together first.` });
  await assertNameFree(userId, input.name);
  const id = newId();
  const now = Date.now();
  await db.run("INSERT INTO categories (id, user_id, name, type, icon, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", [id, userId, input.name, input.type, input.icon, now, now]);
  return (await getCategory(userId, id))!;
}

/** Name and icon can change. The type can't: it would silently turn expenses into income. */
export async function updateCategory(userId: string, id: string, input: CategoryInput): Promise<Category> {
  if (!(await getCategory(userId, id))) throw new ApiError(404, "Category not found.");
  await assertNameFree(userId, input.name, id);
  await db.run("UPDATE categories SET name = ?, icon = ?, updated_at = ? WHERE id = ? AND user_id = ?", [input.name, input.icon, Date.now(), id, userId]);
  return (await getCategory(userId, id))!;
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

async function resolveMerge(userId: string, fromId: unknown, intoId: unknown, q: Db): Promise<{ from: Category; into: Category }> {
  const errors: Record<string, string> = {};
  const from = typeof fromId === "string" ? await getCategory(userId, fromId, q) : null;
  const into = typeof intoId === "string" ? await getCategory(userId, intoId, q) : null;
  if (!from) errors.from = "Choose the category to merge from.";
  if (!into) errors.into = "Choose the category to merge into.";
  else if (from && from.id === into.id) errors.into = "Choose a different category to merge into.";
  else if (from && from.type !== into.type) errors.into = `${from.name} is an ${from.type} category, so it can only merge into another ${from.type} category.`;
  if (Object.keys(errors).length) fail(errors);
  return { from: from!, into: into! };
}

async function budgetLimit(userId: string, category: string, q: Db): Promise<number | null> {
  const r = await q.get<{ l: number }>("SELECT limit_amount AS l FROM budgets WHERE user_id = ? AND category = ?", [userId, category]);
  return r?.l ?? null;
}

/** What a merge would do, without doing it. `today` is YYYY-MM-DD from the caller's clock. */
export async function previewMerge(userId: string, fromId: unknown, intoId: unknown, today: string, q: Db = db): Promise<MergePreview> {
  const { from, into } = await resolveMerge(userId, fromId, intoId, q);
  const conf = (await q.get<{ n: number; total: number; cur: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS total,
            COALESCE(SUM(CASE WHEN to_char(date, 'YYYY-MM') = ? THEN 1 ELSE 0 END),0) AS cur
       FROM transactions WHERE user_id = ? AND category = ? AND status = 'confirmed'`,
    [today.slice(0, 7), userId, from.id],
  ))!;
  const drafts = (await q.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND category = ? AND status <> 'confirmed'", [userId, from.id]))!.n;
  const fromBudget = from.type === "expense" ? await budgetLimit(userId, from.id, q) : null;
  const intoBudget = into.type === "expense" ? await budgetLimit(userId, into.id, q) : null;
  const budgetOutcome = fromBudget === null ? "none" : intoBudget === null ? "moves" : "removed";
  return { from, into, confirmedCount: conf.n, confirmedAmount: conf.total, confirmedThisMonth: conf.cur, draftCount: drafts, fromBudget, intoBudget, budgetOutcome };
}

/**
 * Moves every record of `from` into `into`, then removes `from`.
 * Budgets: if only `from` had a limit it moves to `into`; if both had one, `into` keeps its own and the old one is dropped.
 * It all happens in one database transaction, so a merge either fully happens or not at all.
 */
export function mergeCategories(userId: string, fromId: unknown, intoId: unknown, today: string): Promise<MergePreview> {
  return transaction(async (t) => {
    const preview = await previewMerge(userId, fromId, intoId, today, t);
    await t.run("UPDATE transactions SET category = ?, updated_at = ? WHERE user_id = ? AND category = ?", [preview.into.id, Date.now(), userId, preview.from.id]);
    if (preview.budgetOutcome === "moves") await t.run("UPDATE budgets SET category = ?, updated_at = ? WHERE user_id = ? AND category = ?", [preview.into.id, Date.now(), userId, preview.from.id]);
    else if (preview.budgetOutcome === "removed") await t.run("DELETE FROM budgets WHERE user_id = ? AND category = ?", [userId, preview.from.id]);
    await t.run("DELETE FROM categories WHERE id = ? AND user_id = ?", [preview.from.id, userId]);
    return preview;
  });
}
