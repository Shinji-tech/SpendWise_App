import { toISODate } from "./format";

/** The id of one of the user's categories: "food", "transport", ... for the built-in ones, a random id for added ones. */
export type CategoryId = string;
export type TransactionCategory = string;
export type CategoryType = "expense" | "income";

export const CATEGORY_ICON_KEYS = ["coffee", "bag", "car", "home", "bolt", "heart", "book", "film", "gift", "plane", "briefcase", "income", "dots"] as const;
export type CategoryIconKey = (typeof CATEGORY_ICON_KEYS)[number];
export const CATEGORY_ICON_LABEL: Record<CategoryIconKey, string> = {
  coffee: "Coffee", bag: "Shopping bag", car: "Car", home: "Home", bolt: "Lightning", heart: "Health", book: "Education", film: "Entertainment",
  gift: "Gift", plane: "Travel", briefcase: "Work", income: "Income", dots: "Other",
};

/** A way to sort your records. Expense categories feed budgets; income categories are for money coming in. */
export type Category = { id: CategoryId; name: string; type: CategoryType; icon: CategoryIconKey };

/** The categories every user starts with (design order). "Other" is where unsure receipt guesses land. */
export const DEFAULT_CATEGORIES: Category[] = [
  { id: "food", name: "Food & drinks", type: "expense", icon: "coffee" },
  { id: "transport", name: "Transport", type: "expense", icon: "car" },
  { id: "shopping", name: "Shopping", type: "expense", icon: "bag" },
  { id: "utilities", name: "Utilities", type: "expense", icon: "bolt" },
  { id: "housing", name: "Housing", type: "expense", icon: "home" },
  { id: "other", name: "Other", type: "expense", icon: "dots" },
  { id: "income", name: "Income", type: "income", icon: "income" },
];

/** The id of one of the user's accounts: "cash", "momo" or "vietcombank" for the built-in ones, a random id for added ones. */
export type AccountId = string;
export type AccountKind = "cash" | "bank" | "ewallet";

/** A place your money sits. `opening` is what it held before the first transaction you recorded in it. */
export type Account = { id: AccountId; name: string; kind: AccountKind; last4: string | null; opening: number };

/** Money moved between two of your own accounts: not income and not an expense. */
export type Transfer = { id: string; from: AccountId; to: AccountId; amount: number; date: string; note: string };

export const ACCOUNT_KIND_LABEL: Record<AccountKind, string> = { cash: "Cash", bank: "Bank account", ewallet: "E-wallet" };

/**
 * confirmed     = posted: counts toward balance, budgets and analytics
 * needs_review  = receipt draft waiting for the user to check it
 * processing    = receipt draft still being read
 * Anything other than `confirmed` is a draft and is excluded from totals.
 */
export type TransactionStatus = "confirmed" | "needs_review" | "processing";

/** `url` is set when the file is stored on the server (opens through the authenticated receipt route). */
export type Receipt = { name: string; size: number; kind: "image" | "pdf"; url?: string };

/** Which field of a scanned receipt the reader was unsure about. */
export type ReviewField = "merchant" | "date" | "total" | "items" | "category" | "account" | "general";
export type ReviewFlag = { field: ReviewField; message: string };

export type LineItem = { name: string; quantity: number; unitPrice: number | null; total: number };

/** What was printed on the receipt. Loaded with a single transaction, not with the list. */
export type ReceiptDetails = {
  address: string | null;
  /** HH:MM */
  time: string | null;
  number: string | null;
  subtotal: number | null;
  tax: number | null;
  discount: number | null;
  items: LineItem[];
};

export type Transaction = {
  id: string;
  type: "income" | "expense";
  title: string;
  note: string;
  /** Always positive. `type` decides the direction. */
  amount: number;
  /** YYYY-MM-DD */
  date: string;
  category: TransactionCategory;
  account: AccountId;
  status: TransactionStatus;
  receipt?: Receipt;
  details?: ReceiptDetails;
  /** Only on receipt drafts (needs review): what the reader was unsure about. */
  reviewFlags?: ReviewFlag[];
  createdAt: number;
};

/** The three accounts every user starts with. */
export const DEFAULT_ACCOUNTS: Pick<Account, "id" | "name" | "kind">[] = [
  { id: "cash", name: "Cash", kind: "cash" },
  { id: "vietcombank", name: "Vietcombank", kind: "bank" },
  { id: "momo", name: "MoMo", kind: "ewallet" },
];

export const isDraft = (t: Pick<Transaction, "status">) => t.status !== "confirmed";

/** A monthly limit for one expense category. Saved per user in the database. */
export type Budget = { id: string; category: CategoryId; limit: number };

/** One saving goal. `saved` is the sum of its contributions. */
export type Goal = {
  id: string;
  name: string;
  target: number;
  deadline: string; // YYYY-MM-DD
  saved: number;
  contributionCount: number;
  firstContributionDate: string | null;
  lastContributionDate: string | null;
};
export type GoalContribution = { id: string; amount: number; date: string; note: string };

/** Demo budgets (combined 4,500,000đ), used only by the seed script. New accounts start with none. */
export const DEMO_BUDGETS: { category: CategoryId; limit: number }[] = [
  { category: "housing", limit: 3_000_000 },
  { category: "utilities", limit: 700_000 },
  { category: "shopping", limit: 400_000 },
  { category: "food", limit: 200_000 },
  { category: "transport", limit: 200_000 },
];

/** Demo goals for the seed script, relative to today so they never go stale. New accounts start with none. */
export function buildDemoGoals(now: Date): { name: string; target: number; deadline: string; contributions: { amount: number; date: string }[] }[] {
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const monthEnd = (offset: number) => iso(new Date(now.getFullYear(), now.getMonth() + offset + 1, 0));
  const fifth = (back: number) => {
    const d = new Date(now.getFullYear(), now.getMonth() - back, 5);
    return d > now ? new Date(now.getFullYear(), now.getMonth() - back - 1, 5) : d;
  };
  return [
    { name: "Emergency fund", target: 6_000_000, deadline: monthEnd(3), contributions: [3, 2, 1, 0].map((b) => ({ amount: 750_000, date: iso(fifth(b)) })) },
    { name: "New laptop", target: 6_000_000, deadline: monthEnd(7), contributions: [5, 4, 3, 2, 1, 0].map((b) => ({ amount: 200_000, date: iso(fifth(b)) })) },
  ];
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Demo transfers (design: 1,000,000đ bank to cash and 200,000đ bank to MoMo on the 2nd). Relative to `now`. */
export function buildDemoTransfers(now: Date): Omit<Transfer, "id">[] {
  const day = toISODate(new Date(now.getFullYear(), now.getMonth(), Math.min(2, now.getDate())));
  return [
    { from: "vietcombank", to: "cash", amount: 1_000_000, date: day, note: "" },
    { from: "vietcombank", to: "momo", amount: 200_000, date: day, note: "" },
  ];
}

/**
 * Demo data that reproduces the Dashboard and Transactions designs:
 * this month 12,000,000đ income / 4,320,000đ expenses (7 posted + 2 receipt drafts),
 * last month 12,000,000đ / 4,800,000đ. Dates are relative to `now`.
 */
export function buildSeed(now: Date): Transaction[] {
  const y = now.getFullYear();
  const m = now.getMonth();
  const today = now.getDate();
  const thisMonth = (day: number) => toISODate(new Date(y, m, Math.min(day, today)));
  const lastMonth = (day: number) => toISODate(new Date(y, m - 1, day));
  const monthName = MONTH_NAMES[m];
  const prevMonthName = MONTH_NAMES[(m + 11) % 12];

  type Row = Omit<Transaction, "id" | "createdAt" | "status"> & { status?: TransactionStatus };
  const img = (name: string): Receipt => ({ name, size: 240_000, kind: "image" });
  const pdf = (name: string): Receipt => ({ name, size: 180_000, kind: "pdf" });
  const item = (name: string, quantity: number, unitPrice: number): LineItem => ({ name, quantity, unitPrice, total: quantity * unitPrice });

  const rows: Row[] = [
    // Last month
    { type: "income", title: "Salary", note: `${prevMonthName} salary`, amount: 12_000_000, date: lastMonth(1), category: "income", account: "vietcombank" },
    { type: "expense", title: "Monthly rent", note: `${prevMonthName} apartment rent`, amount: 3_000_000, date: lastMonth(3), category: "housing", account: "vietcombank" },
    { type: "expense", title: "EVN electricity", note: "Electricity, water, wifi", amount: 650_000, date: lastMonth(5), category: "utilities", account: "vietcombank", receipt: pdf("evn-bill.pdf") },
    { type: "expense", title: "Uniqlo", note: "Clothes", amount: 700_000, date: lastMonth(12), category: "shopping", account: "vietcombank", receipt: img("uniqlo.jpg") },
    { type: "expense", title: "Co.opmart", note: "Weekly groceries", amount: 300_000, date: lastMonth(18), category: "food", account: "vietcombank", receipt: img("coopmart.jpg") },
    { type: "expense", title: "Grab", note: "Rides", amount: 150_000, date: lastMonth(20), category: "transport", account: "vietcombank" },
    // This month
    { type: "income", title: "Salary", note: `${monthName} salary`, amount: 12_000_000, date: thisMonth(1), category: "income", account: "vietcombank" },
    { type: "expense", title: "Monthly rent", note: `${monthName} apartment rent`, amount: 3_000_000, date: thisMonth(3), category: "housing", account: "vietcombank" },
    { type: "expense", title: "EVN electricity", note: `${prevMonthName} electricity bill`, amount: 600_000, date: thisMonth(5), category: "utilities", account: "vietcombank", receipt: pdf("evn-bill.pdf") },
    { type: "expense", title: "Shopee", note: "Personal shopping", amount: 450_000, date: thisMonth(6), category: "shopping", account: "vietcombank", receipt: pdf("shopee-order.pdf") },
    { type: "expense", title: "Grab", note: "Ride home", amount: 120_000, date: thisMonth(7), category: "transport", account: "momo", receipt: img("grab-07-oct.png") },
    { type: "expense", title: "Circle K", note: "Snacks and drinks", amount: 85_000, date: thisMonth(8), category: "food", account: "cash", receipt: img("circle-k-08-oct.jpg"),
      details: { address: "112 Lê Lợi, Quận 1, TP. HCM", time: "19:05", number: "CK-0108-3391", subtotal: 85_000, tax: 0, discount: 0,
        items: [item("Coca-Cola lon", 2, 12_000), item("Poca khoai tây", 1, 22_000), item("Sữa chua uống", 3, 13_000)] } },
    { type: "expense", title: "Highlands Coffee", note: "Afternoon coffee and bánh mì", amount: 65_000, date: thisMonth(9), category: "food", account: "cash", receipt: img("highlands-09-oct.jpg"),
      details: { address: "28 Nguyễn Huệ, Quận 1, TP. HCM", time: "14:32", number: "HC-1026-0842", subtotal: 65_000, tax: 0, discount: 0,
        items: [item("Phin Sữa Đá (M)", 1, 39_000), item("Bánh Mì Gà Xé", 1, 26_000)] } },
    // Receipt drafts (not counted anywhere until confirmed)
    { type: "expense", title: "Circle K", note: "", amount: 32_000, date: thisMonth(10), category: "food", account: "cash", status: "needs_review", receipt: img("circle-k-10-oct.jpg") },
    { type: "expense", title: "Highlands Coffee", note: "", amount: 75_000, date: thisMonth(10), category: "food", account: "cash", status: "needs_review", receipt: img("highlands-10-oct.jpg"),
      details: { address: "28 Nguyễn Huệ, Quận 1, TP. HCM", time: "15:10", number: "HC-1026-0911", subtotal: 65_000, tax: 0, discount: 0,
        items: [item("Phin Sữa Đá (M)", 1, 39_000), item("Bánh Mì Gà Xé", 1, 26_000)] } },
  ];

  const base = now.getTime();
  return rows.map((r, i) => ({
    ...r,
    status: r.status ?? "confirmed",
    id: `seed-${i + 1}`,
    createdAt: base - (rows.length - i) * 1000,
  }));
}
