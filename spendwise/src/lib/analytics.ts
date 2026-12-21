import type { CategoryId, Transaction } from "./data";

/**
 * Everything on the Analytics page is computed here from the user's confirmed transactions.
 * Drafts (receipts still being reviewed) never count.
 */

const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (y: number, monthIndex: number) => `${y}-${pad(monthIndex + 1)}`;
export const currentMonthKey = (now: Date) => keyOf(now.getFullYear(), now.getMonth());

/** "2026-12" -> "2026-11" (handles January). */
export function previousMonthKey(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return keyOf(new Date(y, m - 2, 1).getFullYear(), new Date(y, m - 2, 1).getMonth());
}

const parts = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return { y, m: m - 1 };
};

export type MonthChoice = {
  key: string;
  /** "October 2026" */
  label: string;
  /** "1–10 Oct" for the current month (up to today), "1–31 Oct" for a finished one */
  rangeLabel: string;
  /** True for the current month: it isn't finished, so its totals are "so far". */
  partial: boolean;
};

export function describeMonth(key: string, now: Date): MonthChoice {
  const { y, m } = parts(key);
  const partial = key === currentMonthKey(now);
  const lastDay = partial ? now.getDate() : new Date(y, m + 1, 0).getDate();
  return { key, label: `${FULL_MONTHS[m]} ${y}`, rangeLabel: `1–${lastDay} ${SHORT_MONTHS[m]}`, partial };
}

/** The current month plus every earlier month that has confirmed transactions, newest first. */
export function monthChoices(transactions: Transaction[], now: Date): MonthChoice[] {
  const keys = new Set<string>([currentMonthKey(now)]);
  for (const t of transactions) if (t.status === "confirmed") keys.add(t.date.slice(0, 7));
  return [...keys].sort().reverse().map((k) => describeMonth(k, now));
}

export type MonthStats = MonthChoice & {
  shortLabel: string; // "Oct 2026"
  income: number;
  expenses: number;
  net: number;
  incomeCount: number;
  expenseCount: number;
  /** Any confirmed transaction at all in this month. */
  hasData: boolean;
};

export type CategorySlice = { category: CategoryId; amount: number; count: number; /** percent with one decimal */ share: number };
export type Merchant = { name: string; amount: number; count: number; category: CategoryId };

export type Analysis = {
  selected: MonthStats;
  previous: MonthStats;
  slices: CategorySlice[];
  merchants: Merchant[];
  /** Change in expenses against the previous month; null when the previous month has no data. */
  expenseChange: { amount: number; pct: number | null } | null;
  incomeChange: { amount: number; pct: number | null } | null;
};

function stats(confirmed: Transaction[], key: string, now: Date): MonthStats {
  const rows = confirmed.filter((t) => t.date.slice(0, 7) === key);
  const inc = rows.filter((t) => t.type === "income");
  const exp = rows.filter((t) => t.type === "expense");
  const income = inc.reduce((a, t) => a + t.amount, 0);
  const expenses = exp.reduce((a, t) => a + t.amount, 0);
  const d = describeMonth(key, now);
  const { y, m } = parts(key);
  return { ...d, shortLabel: `${SHORT_MONTHS[m]} ${y}`, income, expenses, net: income - expenses, incomeCount: inc.length, expenseCount: exp.length, hasData: rows.length > 0 };
}

const change = (now: number, before: number) => ({ amount: now - before, pct: before > 0 ? Math.round(((now - before) / before) * 100) : null });

export function analyze(transactions: Transaction[], key: string, now: Date): Analysis {
  const confirmed = transactions.filter((t) => t.status === "confirmed");
  const selected = stats(confirmed, key, now);
  const previous = stats(confirmed, previousMonthKey(key), now);
  const expenseRows = confirmed.filter((t) => t.type === "expense" && t.date.slice(0, 7) === key);

  const byCat = new Map<CategoryId, { amount: number; count: number }>();
  const byMerchant = new Map<string, { name: string; amount: number; count: number; biggest: number; category: CategoryId; latest: string }>();
  for (const t of expenseRows) {
    const c = t.category as CategoryId;
    const e = byCat.get(c) ?? { amount: 0, count: 0 };
    e.amount += t.amount;
    e.count += 1;
    byCat.set(c, e);

    const mk = t.title.trim().toLowerCase().replace(/\s+/g, " ");
    const m = byMerchant.get(mk) ?? { name: t.title.trim(), amount: 0, count: 0, biggest: -1, category: c, latest: "" };
    m.amount += t.amount;
    m.count += 1;
    if (t.amount > m.biggest) {
      m.biggest = t.amount;
      m.category = c; // the category of its largest purchase
    }
    if (t.date >= m.latest) {
      m.latest = t.date;
      m.name = t.title.trim(); // show the most recent spelling
    }
    byMerchant.set(mk, m);
  }

  const total = selected.expenses;
  const slices: CategorySlice[] = [...byCat.entries()]
    .map(([category, v]) => ({ category, amount: v.amount, count: v.count, share: total > 0 ? Math.round((v.amount / total) * 1000) / 10 : 0 }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));

  const merchants: Merchant[] = [...byMerchant.values()]
    .map(({ name, amount, count, category }) => ({ name, amount, count, category }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));

  return {
    selected,
    previous,
    slices,
    merchants,
    expenseChange: previous.hasData ? change(selected.expenses, previous.expenses) : null,
    incomeChange: previous.hasData ? change(selected.income, previous.income) : null,
  };
}
