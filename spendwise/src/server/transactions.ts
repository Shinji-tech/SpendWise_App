import { getDb } from "./db";
import { newId } from "./security";
import { receiptExists, type SavedReceipt } from "./receipts";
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
function toTransaction(userId: string, r: Row): Transaction {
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
    if (receiptExists(userId, r.receipt_file)) t.receipt.url = `/api/transactions/${r.id}/receipt`;
  }
  return t;
}

export function listTransactions(userId: string): Transaction[] {
  const rows = getDb()
    .prepare(`SELECT ${COLUMNS} FROM transactions WHERE user_id = ? ORDER BY date DESC, created_at DESC`)
    .all(userId) as Row[];
  return rows.map((r) => toTransaction(userId, r));
}

export function getTransaction(userId: string, id: string): Transaction | null {
  const row = getDb().prepare(`SELECT ${COLUMNS} FROM transactions WHERE id = ? AND user_id = ?`).get(id, userId) as
    | Row
    | undefined;
  return row ? toTransaction(userId, row) : null;
}

/** The stored receipt file name, for the receipt routes (never sent to the browser). */
export function getReceiptFile(userId: string, id: string): { file: string | null; name: string | null } | null {
  const row = getDb()
    .prepare("SELECT receipt_file AS file, receipt_name AS name FROM transactions WHERE id = ? AND user_id = ?")
    .get(id, userId) as { file: string | null; name: string | null } | undefined;
  return row ?? null;
}

export function insertItems(userId: string, transactionId: string, items: LineItem[]) {
  const stmt = getDb().prepare(
    `INSERT INTO transaction_items (id, transaction_id, user_id, position, name, quantity, unit_price, item_total)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  items.forEach((it, i) => stmt.run(newId(), transactionId, userId, i, it.name, it.quantity, it.unitPrice, it.total));
}

/** The account must be one of this user's own accounts. */
function assertOwnAccount(userId: string, account: string) {
  if (!accountExists(userId, account)) fail({ account: "Choose one of your accounts." });
}

/** Account and category must both belong to this user, and the category must fit income vs expense. */
function assertOwnReferences(userId: string, f: TransactionFields) {
  assertOwnAccount(userId, f.account);
  assertCategoryFits(userId, f.type, f.category);
}

export function createTransaction(userId: string, f: TransactionFields, details?: ReceiptDetails): Transaction {
  assertOwnReferences(userId, f);
  const db = getDb();
  const id = newId();
  const now = Date.now();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO transactions
         (id, user_id, type, title, note, amount, date, category, account, status,
          merchant_address, receipt_time, receipt_number, subtotal, tax, discount, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, userId, f.type, f.title, f.note, f.amount, f.date, f.category, f.account, f.status,
      details?.address ?? null, details?.time ?? null, details?.number ?? null,
      details?.subtotal ?? null, details?.tax ?? null, details?.discount ?? null, now, now,
    );
    if (details?.items.length) insertItems(userId, id, details.items);
  })();
  return getTransactionWithDetails(userId, id)!;
}

type DetailRow = {
  merchant_address: string | null;
  receipt_time: string | null;
  receipt_number: string | null;
  subtotal: number | null;
  tax: number | null;
  discount: number | null;
};

/** One transaction plus what the receipt printed (items, tax, discount...). */
export function getTransactionWithDetails(userId: string, id: string): Transaction | null {
  const t = getTransaction(userId, id);
  if (!t) return null;
  const db = getDb();
  const d = db
    .prepare("SELECT merchant_address, receipt_time, receipt_number, subtotal, tax, discount FROM transactions WHERE id = ? AND user_id = ?")
    .get(id, userId) as DetailRow;
  const items = db
    .prepare(
      `SELECT name, quantity, unit_price AS unitPrice, item_total AS total
         FROM transaction_items WHERE transaction_id = ? AND user_id = ? ORDER BY position`,
    )
    .all(id, userId) as LineItem[];
  const flagsRow = db.prepare("SELECT review_flags AS f FROM transactions WHERE id = ? AND user_id = ?").get(id, userId) as { f: string | null };
  if (flagsRow.f && t.status !== "confirmed") {
    try {
      const parsed = JSON.parse(flagsRow.f);
      if (Array.isArray(parsed)) t.reviewFlags = parsed as ReviewFlag[];
    } catch {
      /* ignore damaged flags */
    }
  }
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
function writeDetails(userId: string, id: string, d: ReceiptDetails) {
  const db = getDb();
  db.prepare(
    `UPDATE transactions
        SET merchant_address = ?, receipt_time = ?, receipt_number = ?, subtotal = ?, tax = ?, discount = ?
      WHERE id = ? AND user_id = ?`,
  ).run(d.address, d.time, d.number, d.subtotal, d.tax, d.discount, id, userId);
  db.prepare("DELETE FROM transaction_items WHERE transaction_id = ? AND user_id = ?").run(id, userId);
  insertItems(userId, id, d.items);
}

export function updateTransaction(
  userId: string,
  id: string,
  f: TransactionFields,
  details?: ReceiptDetails,
): Transaction | null {
  assertOwnReferences(userId, f);
  const db = getDb();
  const changed = db.transaction(() => {
    const res = db
      .prepare(
        `UPDATE transactions
            SET type = ?, title = ?, note = ?, amount = ?, date = ?, category = ?, account = ?, status = ?, updated_at = ?
          WHERE id = ? AND user_id = ?`,
      )
      .run(f.type, f.title, f.note, f.amount, f.date, f.category, f.account, f.status, Date.now(), id, userId);
    if (!res.changes) return false;
    if (details) writeDetails(userId, id, details);
    // Once a draft is confirmed, the reader's doubts no longer apply.
    if (f.status === "confirmed") {
      db.prepare("UPDATE transactions SET review_flags = NULL WHERE id = ? AND user_id = ?").run(id, userId);
    }
    return true;
  })();
  return changed ? getTransaction(userId, id) : null;
}

export function setReviewFlags(userId: string, id: string, flags: ReviewFlag[]) {
  getDb()
    .prepare("UPDATE transactions SET review_flags = ? WHERE id = ? AND user_id = ?")
    .run(flags.length ? JSON.stringify(flags) : null, id, userId);
}

/** Deletes the row and returns its stored receipt file name so the caller can remove the file. */
export function deleteTransaction(userId: string, id: string): { deleted: boolean; receiptFile: string | null } {
  const db = getDb();
  const row = db.prepare("SELECT receipt_file AS f FROM transactions WHERE id = ? AND user_id = ?").get(id, userId) as
    | { f: string | null }
    | undefined;
  if (!row) return { deleted: false, receiptFile: null };
  db.prepare("DELETE FROM transactions WHERE id = ? AND user_id = ?").run(id, userId);
  return { deleted: true, receiptFile: row.f };
}

export function setReceipt(userId: string, id: string, r: SavedReceipt): boolean {
  const res = getDb()
    .prepare(
      `UPDATE transactions
          SET receipt_name = ?, receipt_size = ?, receipt_kind = ?, receipt_file = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`,
    )
    .run(r.name, r.size, r.kind, r.file, Date.now(), id, userId);
  return res.changes > 0;
}

export function clearReceipt(userId: string, id: string): boolean {
  const res = getDb()
    .prepare(
      `UPDATE transactions
          SET receipt_name = NULL, receipt_size = NULL, receipt_kind = NULL, receipt_file = NULL, updated_at = ?
        WHERE id = ? AND user_id = ?`,
    )
    .run(Date.now(), id, userId);
  return res.changes > 0;
}
