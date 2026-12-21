import { api } from "./api";
import type { AccountId, TransactionCategory } from "./data";

/** Values suggested by the receipt reader. Nothing is saved until the user confirms in the drawer. */
export type ReceiptSuggestion = {
  title: string | null;
  amount: number | null;
  date: string | null; // YYYY-MM-DD
  category: TransactionCategory | null;
  account: AccountId | null;
  note: string;
  itemCount: number;
  /** Things the reader wasn't sure about, in plain words. */
  flags: string[];
};

export type ReaderStatus = "ready" | "loading" | "error" | "offline";

export async function scanReceipt(file: File): Promise<ReceiptSuggestion> {
  const form = new FormData();
  form.append("file", file);
  const { suggestion } = await api<{ suggestion: ReceiptSuggestion }>("/api/receipts/scan", { form });
  return suggestion;
}

export async function readerStatus(): Promise<ReaderStatus> {
  try {
    return (await api<{ status: ReaderStatus }>("/api/receipts/scan")).status;
  } catch {
    return "offline";
  }
}
