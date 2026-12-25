import type { Account, AccountId, Budget, CategoryId, Transaction, Transfer } from "./data";
import { percent, toISODate } from "./format";

export type CategorySpend = { category: CategoryId; amount: number; share: number };
export type BudgetState = "on_track" | "near_limit" | "at_limit" | "over";

/** Under 90% is on track, 90-99% near the limit, exactly 100% at the limit, above that over budget. */
export function budgetState(spent: number, limit: number): BudgetState {
  if (spent > limit) return "over";
  if (spent === limit) return "at_limit";
  return spent / limit >= 0.9 ? "near_limit" : "on_track";
}

export type BudgetStatus = {
  id: string;
  category: CategoryId;
  state: BudgetState;
  spent: number;
  limit: number;
  /** spent / limit, e.g. 1.125 = 112% */
  ratio: number;
  over: number;
};

export type Summary = {
  monthLabel: string;
  /** First and last day shown, for "1–23 Oct 2026". */
  rangeLabel: string;
  monthTransactions: Transaction[];
  income: number;
  incomeCount: number;
  expenses: number;
  expenseCount: number;
  /** Net change this month (income - expenses). */
  net: number;
  /** Current balance across all confirmed history. */
  balance: number;
  byCategory: CategorySpend[];
  budgets: BudgetStatus[];
  totalLimit: number;
  budgetedSpend: number;
  budgetRemaining: number;
  budgetUsedPct: number;
  prevIncome: number;
  prevExpenses: number;
  prevMonthLabel: string;
  recent: Transaction[];
};

const FULL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const sum = (list: Transaction[]) => list.reduce((acc, t) => acc + t.amount, 0);

/** `openingTotal` = what all accounts held before the first recorded transaction (the sum of their opening balances). */
export function summarize(all: Transaction[], now: Date, budgetList: Budget[] = [], openingTotal = 0): Summary {
  const confirmed = all.filter((t) => t.status === "confirmed");
  const today = toISODate(now);
  const curKey = today.slice(0, 7);
  const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevKey = toISODate(prevDate).slice(0, 7);

  const inMonth = (key: string) => confirmed.filter((t) => t.date.slice(0, 7) === key);
  const monthTransactions = inMonth(curKey);
  const income = sum(monthTransactions.filter((t) => t.type === "income"));
  const expenseList = monthTransactions.filter((t) => t.type === "expense");
  const expenses = sum(expenseList);

  const prev = inMonth(prevKey);
  const prevIncome = sum(prev.filter((t) => t.type === "income"));
  const prevExpenses = sum(prev.filter((t) => t.type === "expense"));

  const balance =
    openingTotal +
    sum(confirmed.filter((t) => t.type === "income")) -
    sum(confirmed.filter((t) => t.type === "expense"));

  const spentBy = new Map<CategoryId, number>();
  for (const t of expenseList) {
    const c = t.category as CategoryId;
    spentBy.set(c, (spentBy.get(c) ?? 0) + t.amount);
  }
  const byCategory: CategorySpend[] = [...spentBy.entries()]
    .map(([category, amount]) => ({ category, amount, share: percent(amount, expenses) }))
    .sort((a, b) => b.amount - a.amount);

  const budgets: BudgetStatus[] = budgetList.map(({ id, category, limit }) => {
    const spent = spentBy.get(category) ?? 0;
    return { id, category, state: budgetState(spent, limit), spent, limit, ratio: spent / limit, over: Math.max(0, spent - limit) };
  });
  const totalLimit = budgetList.reduce((acc, b) => acc + b.limit, 0);
  const budgetedSpend = budgets.reduce((acc, b) => acc + b.spent, 0);

  const recent = [...confirmed]
    .sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : a.date < b.date ? 1 : -1))
    .slice(0, 3);

  const month = now.getMonth();
  return {
    monthLabel: `${FULL_MONTHS[month]} ${now.getFullYear()}`,
    rangeLabel: `1–${now.getDate()} ${SHORT_MONTHS[month]} ${now.getFullYear()}`,
    monthTransactions,
    income,
    incomeCount: monthTransactions.filter((t) => t.type === "income").length,
    expenses,
    expenseCount: expenseList.length,
    net: income - expenses,
    balance,
    byCategory,
    budgets,
    totalLimit,
    budgetedSpend,
    budgetRemaining: totalLimit - budgetedSpend,
    budgetUsedPct: totalLimit > 0 ? percent(budgetedSpend, totalLimit) : 0,
    prevIncome,
    prevExpenses,
    prevMonthLabel: `${SHORT_MONTHS[prevDate.getMonth()]} ${prevDate.getFullYear()}`,
    recent,
  };
}

/* ---------- accounts ---------- */

export type AccountBalance = {
  id: AccountId;
  opening: number;
  income: number;
  expenses: number;
  transfersIn: number;
  transfersOut: number;
  /** opening + income - expenses + transfers in - transfers out */
  balance: number;
};

/**
 * Balance of every account. Only confirmed transactions count (receipt drafts don't);
 * a transfer takes money out of one account and puts the same amount into another.
 */
export function accountBalances(accounts: Account[], transfers: Transfer[], all: Transaction[]): Map<AccountId, AccountBalance> {
  const out = new Map<AccountId, AccountBalance>();
  for (const a of accounts) out.set(a.id, { id: a.id, opening: a.opening, income: 0, expenses: 0, transfersIn: 0, transfersOut: 0, balance: a.opening });
  for (const t of all) {
    if (t.status !== "confirmed") continue;
    const b = out.get(t.account);
    if (!b) continue;
    if (t.type === "income") b.income += t.amount;
    else b.expenses += t.amount;
  }
  for (const tr of transfers) {
    const from = out.get(tr.from);
    const to = out.get(tr.to);
    if (from) from.transfersOut += tr.amount;
    if (to) to.transfersIn += tr.amount;
  }
  for (const b of out.values()) b.balance = b.opening + b.income - b.expenses + b.transfersIn - b.transfersOut;
  return out;
}

export type Reconciliation = {
  monthLabel: string;
  /** "1 Oct" */
  startLabel: string;
  /** Total across all accounts on the first day of the month. */
  opening: number;
  income: number;
  expenses: number;
  /** opening + income - expenses; equals the sum of the account balances. */
  current: number;
  transfers: Transfer[];
  transferTotal: number;
  /** Expenses of this month per account, in account order. */
  expensesByAccount: { id: AccountId; amount: number }[];
};

/** Reconciles the current month: what you started with, what came in and went out, and what you have now. Transfers never change it. */
export function reconcile(accounts: Account[], transfers: Transfer[], all: Transaction[], now: Date): Reconciliation {
  const confirmed = all.filter((t) => t.status === "confirmed");
  const key = toISODate(now).slice(0, 7);
  const start = `${key}-01`;
  const net = (list: Transaction[]) => list.reduce((acc, t) => acc + (t.type === "income" ? t.amount : -t.amount), 0);
  const openings = accounts.reduce((acc, a) => acc + a.opening, 0);
  const before = confirmed.filter((t) => t.date < start);
  const inMonth = confirmed.filter((t) => t.date.slice(0, 7) === key);
  const income = inMonth.filter((t) => t.type === "income").reduce((a, t) => a + t.amount, 0);
  const expenses = inMonth.filter((t) => t.type === "expense").reduce((a, t) => a + t.amount, 0);
  const opening = openings + net(before);
  const monthTransfers = transfers
    .filter((tr) => tr.date.slice(0, 7) === key)
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  return {
    monthLabel: `${FULL_MONTHS[now.getMonth()]} ${now.getFullYear()}`,
    startLabel: `1 ${SHORT_MONTHS[now.getMonth()]}`,
    opening,
    income,
    expenses,
    current: opening + income - expenses,
    transfers: monthTransfers,
    transferTotal: monthTransfers.reduce((a, tr) => a + tr.amount, 0),
    expensesByAccount: accounts.map((a) => ({ id: a.id, amount: inMonth.filter((t) => t.type === "expense" && t.account === a.id).reduce((s2, t) => s2 + t.amount, 0) })),
  };
}
