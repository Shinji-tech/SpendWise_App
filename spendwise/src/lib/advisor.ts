import { analyze, currentMonthKey, describeMonth, previousMonthKey } from "./analytics";
import type { Category, CategoryId, Goal, Transaction } from "./data";
import type { Summary } from "./finance";
import { formatDate, formatVnd } from "./format";
import { goalProgress } from "./goals";

/**
 * Rule-based advisor. It reads the question for what it is about (a category, a month, budgets, goals ...)
 * and answers only from the user's own recorded numbers, so it works offline and never invents a figure.
 * Receipt drafts are never counted, and are mentioned when they would change the answer.
 *
 * To use a real model later, replace the body of `answerQuestion` and keep the signature.
 */

export type AdvisorContext = {
  transactions: Transaction[];
  summary: Summary;
  goals: Goal[];
  /** The user's own categories: their names are what the questions mention. */
  categories: Category[];
  now: Date;
};

/** The three questions from the Advisor design. */
export const SUGGESTIONS = ["How much did I spend on food this month?", "Compare this month with last month", "Am I on track for my goal?"];

/** Extra words that point at one of the built-in categories (only used while that category still exists). */
const CATEGORY_KEYWORDS: Record<string, string[]> = {
  food: ["food", "drink", "coffee", "eat", "restaurant", "snack", "cafe", "lunch", "dinner", "grocer"],
  housing: ["housing", "rent", "apartment"],
  utilities: ["utilit", "electric", "water", "internet", "wifi", "bill"],
  shopping: ["shopping", "shop", "clothes"],
  transport: ["transport", "grab", "taxi", "bus", "ride", "fuel", "commute"],
};

/** Matches a word that *starts with* a keyword, so "eat" doesn't fire on "create". */
const has = (q: string, words: string[]) => words.some((w) => new RegExp(`\\b${w.trim()}`).test(q));

const joinList = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const monthName = (label: string) => label.split(" ")[0];

/** Receipt drafts dated in a month: they are excluded from every figure, so the answer says so. */
function draftsNote(transactions: Transaction[], key: string, category?: CategoryId): string {
  const n = transactions.filter((t) => t.status !== "confirmed" && t.type === "expense" && t.date.slice(0, 7) === key && (!category || t.category === category)).length;
  return n ? `The ${n === 1 ? "receipt draft is" : `${n} receipt drafts are`} excluded until you confirm ${n === 1 ? "it" : "them"}.` : "";
}

/**
 * Which of the user's expense categories a question is about: by name first ("pets", "travel"), then by the
 * usual words for the built-in ones ("coffee" -> Food & drinks). "Other" is never matched by name: it is too common a word.
 */
function findCategory(q: string, categories: Category[]): Category | undefined {
  const expense = categories.filter((c) => c.type === "expense");
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const c of expense) {
    if (c.id === "other") continue;
    const name = c.name.toLowerCase();
    if (q.includes(name)) return c;
    const words = name.split(/[^a-z0-9\u00c0-\u1ef9]+/).filter((w) => w.length >= 4);
    if (words.length && words.some((w) => new RegExp(`\\b${escape(w)}`).test(q))) return c;
  }
  for (const c of expense) {
    const words = CATEGORY_KEYWORDS[c.id];
    if (words && has(q, words)) return c;
  }
  return undefined;
}

export function answerQuestion(question: string, ctx: AdvisorContext): string {
  const { transactions, summary: s, goals, categories, now } = ctx;
  const nameOf = (id: CategoryId) => categories.find((c) => c.id === id)?.name ?? "Unknown category";
  const q = question.toLowerCase();
  const lastMonth = has(q, ["last month", "previous month", "prior month"]);
  const curKey = currentMonthKey(now);
  const key = lastMonth ? previousMonthKey(curKey) : curKey;
  const period = describeMonth(key, now);
  const a = analyze(transactions, key, now);
  const mName = monthName(period.label);
  const where = `in ${mName}`;

  // 1. Compare months
  if (has(q, ["compare", "versus", "vs", "difference", "than last month", "than previous"]) || (has(q, ["last month", "previous month"]) && has(q, ["more", "less", "higher", "lower", "change"]))) {
    const cur = analyze(transactions, curKey, now);
    const { selected: m, previous: p } = cur;
    if (!p.hasData) return `I can't compare yet: there are no confirmed transactions in ${p.label}. ${m.hasData ? `So far in ${m.label} you've recorded ${formatVnd(m.expenses)} of expenses.` : ""}`.trim();
    const diff = m.expenses - p.expenses;
    const range = m.partial ? m.rangeLabel : monthName(m.label);
    let text = `Recorded expenses are ${formatVnd(m.expenses)} for ${range}, compared with ${formatVnd(p.expenses)} for all of ${monthName(p.label)}.`;
    if (diff === 0) text += " That's the same amount";
    else text += ` That's ${formatVnd(diff)} ${diff < 0 ? "less" : "more"}${m.partial ? " so far" : ""}`;
    text += m.partial ? `, but the periods differ. It's too early to conclude your full-month spending will be ${diff <= 0 ? "lower" : "higher"}.` : ".";
    const incDiff = m.income - p.income;
    text += `\n\nIncome: ${formatVnd(m.income)} against ${formatVnd(p.income)}${incDiff === 0 ? " (unchanged)" : ` (${incDiff < 0 ? "down" : "up"} ${formatVnd(incDiff)})`}.`;
    return text;
  }

  // 2. Receipts waiting for review
  if (has(q, ["draft", "review", "receipt", "scan", "pending", "unconfirmed"])) {
    const drafts = transactions.filter((t) => t.status !== "confirmed");
    if (!drafts.length) return "You have no receipts waiting for review. Everything recorded is confirmed.";
    const total = drafts.reduce((acc, t) => acc + (t.type === "expense" ? t.amount : 0), 0);
    return `${plural(drafts.length, "receipt")} ${drafts.length === 1 ? "is" : "are"} waiting for review (${formatVnd(total)} in total): ${joinList(drafts.map((t) => `${t.title} ${formatVnd(t.amount)}`))}.\nThey aren't counted in your balance, budgets or analytics until you confirm them.`;
  }

  // 3. One category: spend, merchants, budget
  const mentioned = findCategory(q, categories);
  if (mentioned) {
    const category = mentioned.id;
    const label = mentioned.name;
    const slice = a.slices.find((c) => c.category === category);
    const drafts = draftsNote(transactions, key, category);
    if (!slice) return [`You haven't recorded any ${label} spending ${where}${lastMonth ? "" : " yet"}.`, drafts].filter(Boolean).join(" ");
    const byMerchant = new Map<string, number>();
    for (const t of transactions) {
      if (t.status === "confirmed" && t.type === "expense" && t.category === category && t.date.slice(0, 7) === key) byMerchant.set(t.title, (byMerchant.get(t.title) ?? 0) + t.amount);
    }
    const merchants = [...byMerchant.entries()].sort((x, y) => y[1] - x[1]);
    let text = `You recorded ${formatVnd(slice.amount)} on ${label} ${where}`;
    text += merchants.length > 1 && merchants.length <= 4 ? `: ${joinList(merchants.map(([n, v]) => `${formatVnd(v)} at ${n}`))}.` : merchants.length === 1 ? `, all at ${merchants[0][0]}.` : `, across ${plural(slice.count, "transaction")}.`;
    text += ` That's ${slice.share}% of your ${formatVnd(a.selected.expenses)} total.`;
    const budget = lastMonth ? undefined : s.budgets.find((b) => b.category === category);
    if (budget) {
      text +=
        budget.over > 0
          ? ` Your ${formatVnd(budget.limit)} ${label.toLowerCase()} budget is ${formatVnd(budget.over)} over.`
          : budget.spent === budget.limit
            ? ` You've used all of your ${formatVnd(budget.limit)} ${label.toLowerCase()} budget.`
            : ` Your ${formatVnd(budget.limit)} ${label.toLowerCase()} budget has ${formatVnd(budget.limit - budget.spent)} remaining.`;
    } else if (!lastMonth) {
      text += ` You haven't set a budget for ${label}.`;
    }
    return [text, drafts].filter(Boolean).join("\n");
  }

  // 4. Goals
  if (has(q, ["goal", "saving", "save", "laptop", "emergency", "on track", "target"])) {
    if (goals.length === 0) return "You haven't created any saving goals yet. Add one on the Goals page and I can tell you where you stand.";
    const lines = goals.map((raw) => {
      const g = goalProgress(raw, now);
      if (g.state === "reached") return `Your ${g.name} is complete: you saved the full ${formatVnd(g.target)}.`;
      let t = `Your ${g.name} is at ${formatVnd(g.saved)} of ${formatVnd(g.target)}, with a ${formatDate(g.deadline)} deadline.`;
      if (g.state === "overdue") return `${t} The deadline has passed with ${formatVnd(g.left)} still to save. Move the deadline on the Goals page to get a monthly plan.`;
      t += ` Saving ${formatVnd(g.suggested)} a month for ${plural(g.monthsLeft, "month")} would close the gap.`;
      if (g.contributionCount > 0 && g.firstContributionDate) {
        const [fy, fm] = g.firstContributionDate.split("-").map(Number);
        const months = Math.max(1, (now.getFullYear() - fy) * 12 + (now.getMonth() + 1 - fm) + 1);
        const avg = Math.round(g.saved / months / 1000) * 1000;
        t += ` So far you've added ${formatVnd(g.saved)} over ${plural(months, "month")}, about ${formatVnd(avg)} a month, ${avg >= g.suggested ? "which is at or above" : "which is below"} that pace.`;
      } else {
        t += " You haven't added any savings to it yet.";
      }
      return t;
    });
    return `${lines.join("\n\n")}\n\nI can't see your future income, so I can't say for certain whether you'll stay on track.`;
  }

  // 5. Budgets
  if (has(q, ["budget", "limit", "overspen", "over", "remaining", "left"])) {
    if (s.budgets.length === 0) return "You haven't set any budgets yet. Create one on the Budgets page and I can tell you how much is left in each category.";
    const overs = s.budgets.filter((b) => b.over > 0);
    const near = s.budgets.filter((b) => b.state === "near_limit" || b.state === "at_limit");
    const parts: string[] = [];
    parts.push(overs.length ? `${overs.length === 1 ? "One budget is" : `${overs.length} budgets are`} over in ${s.monthLabel}:\n${overs.map((b) => `• ${nameOf(b.category)}: ${formatVnd(b.over)} over its ${formatVnd(b.limit)} limit`).join("\n")}` : `No budget is over its limit in ${s.monthLabel}.`);
    if (near.length) parts.push(`Close to the limit: ${joinList(near.map((b) => `${nameOf(b.category)} (${formatVnd(b.limit - b.spent)} left)`))}.`);
    parts.push(`Across all budgets you've used ${s.budgetUsedPct}% of ${formatVnd(s.totalLimit)}, ${s.budgetRemaining < 0 ? `${formatVnd(-s.budgetRemaining)} over` : `${formatVnd(s.budgetRemaining)} remaining`}.`);
    return parts.join("\n\n");
  }

  // 6. Balance
  if (has(q, ["balance", "how much do i have", "net worth", "total money"])) {
    return `Your balance across all accounts is ${formatVnd(s.balance)}, counting confirmed transactions only. In ${s.monthLabel} so far it changed by ${s.net >= 0 ? "+" : "−"}${formatVnd(s.net)}.${s.balance !== 0 && goals.length ? `\n\n${formatVnd(goals.reduce((x, g) => x + g.saved, 0))} of that is earmarked for your saving goals; it isn't extra money.` : ""}`;
  }

  // 7. Income
  if (has(q, ["income", "earn", "salary", "paid"])) {
    const m = a.selected;
    const p = a.previous;
    return `You've recorded ${formatVnd(m.income)} of income in ${period.label} (${plural(m.incomeCount, "entry", "entries")}).${p.hasData ? ` ${p.label} had ${formatVnd(p.income)}.` : ""}`;
  }

  // 8. Biggest
  if (has(q, ["biggest", "largest", "most", "highest", "top", "merchant"])) {
    if (!a.slices.length) return `There are no confirmed expenses recorded in ${period.label} yet.`;
    const top = a.slices[0];
    const m = a.merchants[0];
    return `Your biggest category in ${period.label} is ${nameOf(top.category)} at ${formatVnd(top.amount)} (${top.share}% of spending). Your biggest merchant is ${m.name} at ${formatVnd(m.amount)}.${a.merchants[1] ? ` Next: ${joinList(a.merchants.slice(1, 3).map((x) => `${x.name} ${formatVnd(x.amount)}`))}.` : ""}`;
  }

  // 9. Overview of the month
  if (has(q, ["spend", "spent", "expense", "doing", "summary", "overview", "month", "hello", "hey", "help"]) || /^hi\b/.test(q.trim())) {
    const m = a.selected;
    if (!m.hasData) return `You haven't recorded any confirmed transactions in ${period.label}${lastMonth ? "" : " yet"}.`;
    const top = a.slices[0];
    const drafts = draftsNote(transactions, key);
    const head = `In ${period.rangeLabel} ${mName} you've earned ${formatVnd(m.income)} and spent ${formatVnd(m.expenses)}, leaving ${formatVnd(Math.abs(m.net))} ${m.net >= 0 ? "ahead" : "short"}.${top ? ` ${nameOf(top.category)} is your biggest cost at ${formatVnd(top.amount)} (${top.share}%).` : ""}`;
    const budgets = !lastMonth && s.budgets.length ? `\nBudgets: ${s.budgetUsedPct}% used, ${s.budgetRemaining >= 0 ? `${formatVnd(s.budgetRemaining)} remaining` : `${formatVnd(-s.budgetRemaining)} over`}.` : "";
    return [head + budgets, drafts].filter(Boolean).join("\n");
  }

  return "I can't answer that from your records. I can help with your spending, categories, budgets, saving goals, balance and month comparisons. Try one of the suggestions.";
}
