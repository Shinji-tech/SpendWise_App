import { db, transaction, type Db } from "./db";
import { newId } from "./security";
import { ApiError } from "./http";
import { fail, isRealDate } from "./validation";
import { formatVnd } from "@/lib/format";
import type { Goal, GoalContribution } from "@/lib/data";

const MAX_AMOUNT = 100_000_000_000;

type Row = {
  id: string; name: string; target_amount: number; deadline: string;
  saved: number; n: number; first: string | null; last: string | null;
};

const SELECT = `
  SELECT g.id, g.name, g.target_amount, g.deadline,
         COALESCE(SUM(c.amount), 0) AS saved, COUNT(c.id) AS n, MIN(c.date) AS first, MAX(c.date) AS last
  FROM goals g LEFT JOIN goal_contributions c ON c.goal_id = g.id`;

const toGoal = (r: Row): Goal => ({
  id: r.id, name: r.name, target: r.target_amount, deadline: r.deadline,
  saved: r.saved, contributionCount: r.n, firstContributionDate: r.first, lastContributionDate: r.last,
});

/** Today in the server's calendar, +1 day of slack for users in timezones ahead of it. */
const latestAllowedDate = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const earliestAllowedDeadline = () => new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/* ---------- parsing ---------- */

export function parseName(v: unknown): string {
  const name = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (name.length < 2) fail({ name: "Enter a goal name (at least 2 characters)." });
  if (name.length > 40) fail({ name: "Keep the name to 40 characters or fewer." });
  return name;
}

export function parseAmount(v: unknown, field: "target" | "amount"): number {
  const n = typeof v === "number" ? v : NaN;
  if (!Number.isInteger(n) || n <= 0) fail({ [field]: field === "target" ? "Enter a target greater than 0." : "Enter an amount greater than 0." });
  if (n > MAX_AMOUNT) fail({ [field]: "That amount is too large." });
  return n;
}

export function parseDeadline(v: unknown, current?: string): string {
  const d = typeof v === "string" ? v : "";
  if (!isRealDate(d)) fail({ deadline: "Pick a deadline." });
  if (d !== current && d < earliestAllowedDeadline()) fail({ deadline: "The deadline can't be in the past." });
  if (d > "2100-12-31") fail({ deadline: "That deadline is too far away." });
  return d;
}

export function parseContributionDate(v: unknown): string {
  const d = typeof v === "string" ? v : "";
  if (!isRealDate(d)) fail({ date: "Pick a date." });
  if (d > latestAllowedDate()) fail({ date: "The date can't be in the future." });
  if (d < "2000-01-01") fail({ date: "That date is too far back." });
  return d;
}

export function parseNote(v: unknown): string {
  const n = typeof v === "string" ? v.trim() : "";
  if (n.length > 120) fail({ note: "Keep the note to 120 characters or fewer." });
  return n;
}

/* ---------- queries (every one filters by user_id) ---------- */

export async function listGoals(userId: string): Promise<Goal[]> {
  return (await db.all<Row>(`${SELECT} WHERE g.user_id = ? GROUP BY g.id ORDER BY g.deadline, g.created_at, g.id`, [userId])).map(toGoal);
}

export async function getGoal(userId: string, id: string, q: Db = db): Promise<Goal | null> {
  const r = await q.get<Row>(`${SELECT} WHERE g.id = ? AND g.user_id = ? GROUP BY g.id`, [id, userId]);
  return r ? toGoal(r) : null;
}

async function need(userId: string, id: string, q: Db = db): Promise<Goal> {
  const g = await getGoal(userId, id, q);
  if (!g) throw new ApiError(404, "Goal not found.");
  return g;
}

export async function listContributions(userId: string, goalId: string): Promise<GoalContribution[]> {
  await need(userId, goalId);
  return db.all<GoalContribution>("SELECT id, amount, date, note FROM goal_contributions WHERE goal_id = ? AND user_id = ? ORDER BY date DESC, created_at DESC, id", [goalId, userId]);
}

export async function createGoal(userId: string, name: string, target: number, deadline: string): Promise<Goal> {
  const id = newId();
  const now = Date.now();
  await db.run("INSERT INTO goals (id, user_id, name, target_amount, deadline, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", [id, userId, name, target, deadline, now, now]);
  return need(userId, id);
}

export async function updateGoal(userId: string, id: string, fields: { name: string; target: number; deadline: string }): Promise<Goal> {
  const g = await need(userId, id);
  if (fields.target < g.saved) fail({ target: `The target can't be lower than the ${formatVnd(g.saved)} already saved.` });
  await db.run("UPDATE goals SET name = ?, target_amount = ?, deadline = ?, updated_at = ? WHERE id = ? AND user_id = ?", [fields.name, fields.target, fields.deadline, Date.now(), id, userId]);
  return need(userId, id);
}

export async function deleteGoal(userId: string, id: string): Promise<void> {
  const res = await db.run("DELETE FROM goals WHERE id = ? AND user_id = ?", [id, userId]);
  if (!res.changes) throw new ApiError(404, "Goal not found.");
}

/** Add savings. Saving more than what's left would overshoot the goal, so it is refused with the amount that is left. */
export async function addContribution(userId: string, goalId: string, amount: number, date: string, note: string): Promise<Goal> {
  await transaction(async (t) => {
    // Lock the goal's row so two simultaneous requests can't both pass the "amount left" check.
    if (!(await t.get("SELECT id FROM goals WHERE id = ? AND user_id = ? FOR UPDATE", [goalId, userId]))) throw new ApiError(404, "Goal not found.");
    const g = await need(userId, goalId, t);
    const left = g.target - g.saved;
    if (left <= 0) fail({ amount: "This goal is already fully saved." });
    if (amount > left) fail({ amount: `That's more than the ${formatVnd(left)} left to save.` });
    await t.run("INSERT INTO goal_contributions (id, goal_id, user_id, amount, date, note, created_at) VALUES (?,?,?,?,?,?,?)", [newId(), goalId, userId, amount, date, note, Date.now()]);
  });
  return need(userId, goalId);
}

export async function deleteContribution(userId: string, goalId: string, contributionId: string): Promise<Goal> {
  await need(userId, goalId);
  const res = await db.run("DELETE FROM goal_contributions WHERE id = ? AND goal_id = ? AND user_id = ?", [contributionId, goalId, userId]);
  if (!res.changes) throw new ApiError(404, "Contribution not found.");
  return need(userId, goalId);
}
