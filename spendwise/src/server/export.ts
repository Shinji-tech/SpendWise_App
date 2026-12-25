import { zipSync, strToU8 } from "fflate";
import { db } from "./db";
import { readReceipt } from "./receipts";
import { isRealDate } from "./validation";
import { ApiError } from "./http";

const MAX_RECEIPT_BYTES_TOTAL = 150 * 1024 * 1024;

/**
 * One CSV cell. Quotes cells that need it, and defuses spreadsheet formulas: text that starts with = + - @ (or a tab or
 * carriage return) is prefixed with an apostrophe, so a hostile merchant name read from a receipt can't run as a formula in Excel.
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "number" ? String(v) : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  // The BOM makes Excel read the file as UTF-8, so Vietnamese letters show correctly.
  return "\ufeff" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export type Range = { from: string | null; to: string | null };

export function parseRange(from: unknown, to: unknown): Range {
  const f = typeof from === "string" && from ? from : null;
  const t = typeof to === "string" && to ? to : null;
  if ((f && !isRealDate(f)) || (t && !isRealDate(t))) throw new ApiError(400, "Choose a valid date range.", { range: "Choose a valid date range." });
  if (f && t && f > t) throw new ApiError(400, "The start date must be before the end date.", { range: "The start date must be before the end date." });
  return { from: f, to: t };
}

const safe = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "receipt";

type Tx = {
  id: string; date: string; type: string; title: string; note: string; amount: number; category: string; account: string; status: string;
  receipt_file: string | null; receipt_name: string | null; merchant_address: string | null; receipt_time: string | null; receipt_number: string | null;
  subtotal: number | null; tax: number | null; discount: number | null;
};

/** Everything the user has, as CSV files plus receipt images, in one ZIP. */
export async function buildExport(userId: string, range: Range, todayIso: string): Promise<{ zip: Uint8Array; counts: Record<string, number> }> {
  // Optional date limits become extra "AND col >= ?" conditions; the values are appended after the user id.
  const rangeSql = (col: string) => `${range.from ? ` AND ${col} >= ?` : ""}${range.to ? ` AND ${col} <= ?` : ""}`;
  const rangeParams = [userId, ...(range.from ? [range.from] : []), ...(range.to ? [range.to] : [])];

  const catName = new Map((await db.all<{ id: string; name: string }>("SELECT id, name FROM categories WHERE user_id = ?", [userId])).map((c) => [c.id, c.name]));
  const accName = new Map((await db.all<{ id: string; name: string }>("SELECT id, name FROM accounts WHERE user_id = ?", [userId])).map((a) => [a.id, a.name]));

  const txs = await db.all<Tx>(
    `SELECT id, date, type, title, note, amount, category, account, status, receipt_file, receipt_name, merchant_address, receipt_time,
            receipt_number, subtotal, tax, discount
       FROM transactions WHERE user_id = ?${rangeSql("date")} ORDER BY date, created_at, id`,
    rangeParams,
  );

  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  let receiptBytes = 0;
  let receiptsIncluded = 0;
  let receiptsSkipped = 0;
  const receiptPath = new Map<string, string>();
  // Fetch receipt files a few at a time (they may live in remote storage).
  const withFile = txs.filter((t) => t.receipt_file);
  for (let i = 0; i < withFile.length; i += 5) {
    const batch = withFile.slice(i, i + 5);
    const got = await Promise.all(batch.map((t) => readReceipt(userId, t.receipt_file as string).catch(() => null)));
    batch.forEach((t, k) => {
      const r = got[k];
      if (!r) return; // the file is gone
      if (receiptBytes + r.data.length > MAX_RECEIPT_BYTES_TOTAL) {
        receiptsSkipped++;
        return;
      }
      const ext = (t.receipt_file as string).split(".").pop();
      const p = `receipts/${t.date}_${safe(t.title)}_${t.id.slice(0, 8)}.${ext}`;
      files[p] = [new Uint8Array(r.data), { level: 0 }]; // photos and PDFs are already compressed
      receiptBytes += r.data.length;
      receiptsIncluded++;
      receiptPath.set(t.id, p);
    });
  }

  files["transactions.csv"] = strToU8(
    toCsv(
      ["Date", "Type", "Title", "Note", "Amount (VND)", "Category", "Account", "Status", "Receipt file", "Merchant address", "Receipt time", "Receipt number", "Subtotal", "Tax", "Discount"],
      txs.map((t) => [t.date, t.type, t.title, t.note, t.amount, catName.get(t.category) ?? t.category, accName.get(t.account) ?? t.account, t.status, receiptPath.get(t.id) ?? "", t.merchant_address, t.receipt_time, t.receipt_number, t.subtotal, t.tax, t.discount]),
    ),
  );

  const items = await db.all<{ date: string; title: string; name: string; quantity: number; unit_price: number | null; item_total: number }>(
    `SELECT t.date, t.title, i.name, i.quantity, i.unit_price, i.item_total
       FROM transaction_items i JOIN transactions t ON t.id = i.transaction_id
      WHERE i.user_id = ?${rangeSql("t.date")} ORDER BY t.date, t.created_at, i.position`,
    rangeParams,
  );
  files["receipt_items.csv"] = strToU8(toCsv(["Transaction date", "Merchant", "Item", "Quantity", "Unit price", "Item total"], items.map((i) => [i.date, i.title, i.name, i.quantity, i.unit_price, i.item_total])));

  const transfers = await db.all<{ date: string; from_account: string; to_account: string; amount: number; note: string }>(
    `SELECT date, from_account, to_account, amount, note FROM transfers WHERE user_id = ?${rangeSql("date")} ORDER BY date, created_at, id`,
    rangeParams,
  );
  files["transfers.csv"] = strToU8(toCsv(["Date", "From account", "To account", "Amount (VND)", "Note"], transfers.map((t) => [t.date, accName.get(t.from_account) ?? t.from_account, accName.get(t.to_account) ?? t.to_account, t.amount, t.note])));

  // Account balances are "as of today": opening + all confirmed income - expenses + transfers in - out, whatever the range.
  const accounts = await db.all<{ id: string; name: string; kind: string; last4: string | null; opening: number }>(
    "SELECT id, name, kind, last4, opening_balance AS opening FROM accounts WHERE user_id = ? ORDER BY created_at, id",
    [userId],
  );
  const net = async (sql: string, id: string) => (await db.get<{ v: number }>(sql, [userId, id]))!.v;
  const accountRows: unknown[][] = [];
  for (const a of accounts) {
    const income = await net("SELECT COALESCE(SUM(amount),0) AS v FROM transactions WHERE user_id = ? AND account = ? AND status = 'confirmed' AND type = 'income'", a.id);
    const expense = await net("SELECT COALESCE(SUM(amount),0) AS v FROM transactions WHERE user_id = ? AND account = ? AND status = 'confirmed' AND type = 'expense'", a.id);
    const tin = await net("SELECT COALESCE(SUM(amount),0) AS v FROM transfers WHERE user_id = ? AND to_account = ?", a.id);
    const tout = await net("SELECT COALESCE(SUM(amount),0) AS v FROM transfers WHERE user_id = ? AND from_account = ?", a.id);
    accountRows.push([a.name, a.kind, a.last4, a.opening, a.opening + income - expense + tin - tout]);
  }
  files["accounts.csv"] = strToU8(toCsv(["Name", "Type", "Last 4 digits", "Starting balance (VND)", "Current balance (VND)"], accountRows));

  const budgets = await db.all<{ category: string; limit_amount: number }>("SELECT category, limit_amount FROM budgets WHERE user_id = ? ORDER BY created_at, id", [userId]);
  files["budgets.csv"] = strToU8(toCsv(["Category", "Monthly limit (VND)"], budgets.map((b) => [catName.get(b.category) ?? b.category, b.limit_amount])));

  const goals = await db.all<{ id: string; name: string; target_amount: number; deadline: string; saved: number }>(
    `SELECT g.id, g.name, g.target_amount, g.deadline, COALESCE((SELECT SUM(amount) FROM goal_contributions c WHERE c.goal_id = g.id),0) AS saved FROM goals g WHERE g.user_id = ? ORDER BY g.created_at, g.id`,
    [userId],
  );
  files["goals.csv"] = strToU8(toCsv(["Name", "Target (VND)", "Deadline", "Saved so far (VND)"], goals.map((g) => [g.name, g.target_amount, g.deadline, g.saved])));
  const savings = await db.all<{ goal: string; date: string; amount: number; note: string }>(
    `SELECT g.name AS goal, c.date, c.amount, c.note FROM goal_contributions c JOIN goals g ON g.id = c.goal_id WHERE c.user_id = ?${rangeSql("c.date")} ORDER BY c.date, c.created_at, c.id`,
    rangeParams,
  );
  files["goal_savings.csv"] = strToU8(toCsv(["Goal", "Date", "Amount (VND)", "Note"], savings.map((s) => [s.goal, s.date, s.amount, s.note])));

  const cats = await db.all<{ name: string; type: string; icon: string }>("SELECT name, type, icon FROM categories WHERE user_id = ? ORDER BY created_at, id", [userId]);
  files["categories.csv"] = strToU8(toCsv(["Name", "Type", "Icon"], cats.map((c) => [c.name, c.type, c.icon])));

  const readme = [
    "SpendWise data export",
    `Exported on ${todayIso}`,
    `Date range: ${range.from || range.to ? `${range.from ?? "the beginning"} to ${range.to ?? "today"}` : "all time"} (applies to transactions, receipt items, transfers and goal savings)`,
    "Accounts, budgets, goals and categories are always exported as they are today.",
    "",
    `transactions.csv      ${txs.length} rows (receipt drafts have Status needs_review or processing)`,
    `receipt_items.csv     ${items.length} rows`,
    `transfers.csv         ${transfers.length} rows (moves between your own accounts, not income or expenses)`,
    `accounts.csv          ${accounts.length} rows`,
    `budgets.csv           ${budgets.length} rows`,
    `goals.csv             ${goals.length} rows`,
    `goal_savings.csv      ${savings.length} rows`,
    `categories.csv        ${cats.length} rows`,
    `receipts/             ${receiptsIncluded} receipt files${receiptsSkipped ? ` (${receiptsSkipped} more were left out to keep this file under ${MAX_RECEIPT_BYTES_TOTAL / 1024 / 1024} MB; export a shorter date range to get them)` : ""}`,
    "",
    "The CSV files are UTF-8. Text that would look like a spreadsheet formula starts with an apostrophe.",
  ].join("\r\n");
  files["README.txt"] = strToU8(readme);

  return {
    zip: zipSync(files),
    counts: { transactions: txs.length, transfers: transfers.length, receipts: receiptsIncluded, receiptsSkipped },
  };
}
