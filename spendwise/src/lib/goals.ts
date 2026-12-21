import type { Goal } from "./data";

export type GoalState = "active" | "reached" | "overdue";

export type GoalProgress = Goal & {
  state: GoalState;
  /** Whole percent. Only 100 once the goal is actually reached (never rounds up to 100). */
  pct: number;
  left: number;
  /** Calendar months from this month to the deadline month, both included. 0 once the deadline has passed. */
  monthsLeft: number;
  /** What to set aside each month, rounded up to the next 1,000đ. */
  suggested: number;
};

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function goalProgress(g: Goal, now: Date): GoalProgress {
  const left = Math.max(0, g.target - g.saved);
  const reached = g.saved >= g.target;
  const [dy, dm] = g.deadline.split("-").map(Number);
  const today = iso(now);
  const overdue = !reached && g.deadline < today;
  const monthsLeft = overdue ? 0 : Math.max(1, (dy - now.getFullYear()) * 12 + (dm - (now.getMonth() + 1)) + 1);
  const raw = overdue ? left : left / Math.max(1, monthsLeft);
  const suggested = reached ? 0 : Math.min(left, Math.ceil(raw / 1000) * 1000);
  return {
    ...g,
    state: reached ? "reached" : overdue ? "overdue" : "active",
    pct: reached ? 100 : Math.min(99, Math.floor((g.saved / g.target) * 100)),
    left,
    monthsLeft,
    suggested,
  };
}
