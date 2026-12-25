import { db, transaction, type Db } from "./db";
import { newId } from "./security";
import type { SavedReceipt } from "./receipts";
import { fail, type TransactionFields } from "./validation";
import { accountExists } from "./accounts";
import { assertCategoryFits } from "./categories";
import type { LineItem, ReceiptDetails, ReviewFlag, Transaction } from "@/lib/data";

type Row = {
  id: string;
  type: "income" | "expense";
  title: string;
  note: string;
  amount: number;
  date: string;
  category: Transaction["category"];
  account: Transaction["account"];
  status: Transaction["status"];
  receipt_name: string | null;
  receipt_size: number | null;
  receipt_kind: "image" | "pdf" | null;
  receipt_file: string | null;
  created_at: number;
};

const COLUMNS =
  "id, type, title, note, amount, date, category, account, status, receipt_name, receipt_size, receipt_kind, receipt_file, created_at";

/** Every query below filters by user_id, so one user can never read or change another's rows. */
function toTransaction(r: Row): Transaction {
  const t: Transaction = {
    id: r.id,
    type: r.type,
    title: r.title,
    note: r.note,
    amount: r.amount,
    date: r.date,
    category: r.category,
    account: r.account,
    status: r.status,
    createdAt: r.created_at,
  };
  if (r.receipt_name && r.receipt_kind) {
    t.receipt = { name: r.receipt_name, size: r.receipt_size ?? 0, kind: r.receipt_kind };
    // A stored file name means there is a file to download (checking storage once per row would be slow when it is remote).
    if (r.receipt_file) t.receipt.url = `/api/transactions/${r.id}/receipt`;
  }
  return t;
}

export async function listTransactions(userId: string): Promise<Transaction[]> {
  const rows = await db.all<Row>(`SELECT ${COLUMNS} FROM transactions WHERE user_id = ? ORDER BY date DESC, created_at DESC`, [userId]);
  return rows.map(toTransaction);
}

export async function getTransaction(userId: string, id: string, q: Db = db): Promise<Transaction | null> {
  const row = await q.get<Row>(`SELECT ${COLUMNS} FROM transactions WHERE id = ? AND user_id = ?`, [id, userId]);
  return row ? toTransaction(row) : null;
}

/** The stored receipt file name, for the receipt routes (never sent to the browser). */
export async function getReceiptFile(userId: string, id: string): Promise<{ file: string | null; name: string | null } | null> {
  const row = await db.get<{ file: string | null; name: string | null }>("SELECT receipt_file AS file, receipt_name AS name FROM transactions WHERE id = ? AND user_id = ?", [id, userId]);
  return row ?? null;
}

export async function insertItems(userId: string, transactionId: string, items: LineItem[], q: Db = db) {
  for (const [i, it] of items.entries()) {
    await q.run(
      `INSERT INTO transaction_items (id, transaction_id, user_id, position, name, quantity, unit_price, item_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId(), transactionId, userId, i, it.name, it.quantity, it.unitPrice, it.total],
    );
  }
}

/** The account must be one of this user's own accounts. */
async function assertOwnAccount(userId: string, account: string) {
  if (!(await accountExists(userId, account))) fail({ account: "Choose one of your accounts." });
}

/** Account and category must both belong to this user, and the category must fit income vs expense. */
async function assertOwnReferences(userId: string, f: TransactionFields) {
  await assertOwnAccount(userId, f.account);
  await assertCategoryFits(userId, f.type, f.category);
}

export async function createTransaction(userId: string, f: TransactionFields, details?: ReceiptDetails): Promise<Transaction> {
  await assertOwnReferences(userId, f);
  const id = newId();
  const now = Date.now();
  await transaction(async (t) => {
    await t.run(
      `INSERT INTO transactions
         (id, user_id, type, title, note, amount, date, category, account, status,
          merchant_address, receipt_time, receipt_number, subtotal, tax, discount, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, userId, f.type, f.title, f.note, f.amount, f.date, f.category, f.account, f.status,
        details?.address ?? null, details?.time ?? null, details?.number ?? null,
        details?.subtotal ?? null, details?.tax ?? null, details?.discount ?? null, now, now,
      ],
    );
    if (details?.items.length) await insertItems(userId, id, details.items, t);
  });
  return (await getTransactionWithDetails(userId, id))!;
}

type DetailRow = {
  merchant_address: string | null;
  receipt_time: string | null;
  receipt_number: string | null;
  subtotal: number | null;
  tax: number | null;
  discount: number | null;
  review_flags: unknown; // JSONB: already a parsed array when read
};

/** One transaction plus what the receipt printed (items, tax, discount...). */
export async function getTransactionWithDetails(userId: string, id: string): Promise<Transaction | null> {
  const t = await getTransaction(userId, id);
  if (!t) return null;
  const d = (await db.get<DetailRow>(
    "SELECT merchant_address, receipt_time, receipt_number, subtotal, tax, discount, review_flags FROM transactions WHERE id = ? AND user_id = ?",
    [id, userId],
  ))!;
  const items = await db.all<LineItem>(
    `SELECT name, quantity, unit_price AS unitPrice, item_total AS total
       FROM transaction_items WHERE transaction_id = ? AND user_id = ? ORDER BY position`,
    [id, userId],
  );
  if (Array.isArray(d.review_flags) && t.status !== "confirmed") t.reviewFlags = d.review_flags as ReviewFlag[];
  const has = items.length || d.merchant_address || d.receipt_time || d.receipt_number || d.subtotal !== null || d.tax !== null || d.discount !== null;
  if (has) {
    t.details = {
      address: d.merchant_address,
      time: d.receipt_time,
      number: d.receipt_number,
      subtotal: d.subtotal,
      tax: d.tax,
      discount: d.discount,
      items,
    };
  }
  return t;
}

/** Replaces what the receipt printed (columns + line items). Runs inside the caller's DB transaction. */
async function writeDetails(userId: string, id: string, d: ReceiptDetails, t: Db) {
  await t.run(
    `UPDATE transactions
        SET merchant_address = ?, receipt_time = ?, receipt_number = ?, subtotal = ?, tax = ?, discount = ?
      WHERE id = ? AND user_id = ?`,
    [d.address, d.time, d.number, d.subtotal, d.tax, d.discount, id, userId],
  );
  await t.run("DELETE FROM transaction_items WHERE transaction_id = ? AND user_id = ?", [id, userId]);
  await insertItems(userId, id, d.items, t);
}

export async function updateTransaction(
  userId: string,
  id: string,
  f: TransactionFields,
  details?: ReceiptDetails,
): Promise<Transaction | null> {
  await assertOwnReferences(userId, f);
  const changed = await transaction(async (t) => {
    const res = await t.run(
      `UPDATE transactions
          SET type = ?, title = ?, note = ?, amount = ?, date = ?, category = ?, account = ?, status = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`,
      [f.type, f.title, f.note, f.amount, f.date, f.category, f.account, f.status, Date.now(), id, userId],
    );
    if (!res.changes) return false;
    if (details) await writeDetails(userId, id, details, t);
    // Once a draft is confirmed, the reader's doubts no longer apply.
    if (f.status === "confirmed") {
      await t.run("UPDATE transactions SET review_flags = NULL WHERE id = ? AND user_id = ?", [id, userId]);
    }
    return true;
  });
  return changed ? getTransaction(userId, id) : null;
}

export async function setReviewFlags(userId: string, id: string, flags: ReviewFlag[]) {
  await db.run("UPDATE transactions SET review_flags = ? WHERE id = ? AND user_id = ?", [flags.length ? JSON.stringify(flags) : null, id, userId]);
}

/** Deletes the row and returns its stored receipt file name so the caller can remove the file. */
export async function deleteTransaction(userId: string, id: string): Promise<{ deleted: boolean; receiptFile: string | null }> {
  const row = await db.get<{ f: string | null }>("DELETE FROM transactions WHERE id = ? AND user_id = ? RETURNING receipt_file AS f", [id, userId]);
  if (!row) return { deleted: false, receiptFile: null };
  return { deleted: true, receiptFile: row.f };
}

export async function setReceipt(userId: string, id: string, r: SavedReceipt): Promise<boolean> {
  const res = await db.run(
    `UPDATE transactions
        SET receipt_name = ?, receipt_size = ?, receipt_kind = ?, receipt_file = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
    [r.name, r.size, r.kind, r.file, Date.now(), id, userId],
  );
  return res.changes > 0;
}

export async function clearReceipt(userId: string, id: string): Promise<boolean> {
  const res = await db.run(
    `UPDATE transactions
        SET receipt_name = NULL, receipt_size = NULL, receipt_kind = NULL, receipt_file = NULL, updated_at = ?
      WHERE id = ? AND user_id = ?`,
    [Date.now(), id, userId],
  );
  return res.changes > 0;
}
