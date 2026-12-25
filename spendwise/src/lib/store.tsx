"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiClientError } from "./api";
import type { Transaction } from "./data";

/**
 * Transactions live in the PostgreSQL database and are loaded through the API for the
 * logged-in user. The screens keep the same list in memory, so filtering, sorting and
 * totals stay instant; every change is saved to the server first.
 */

/** Fields the caller provides when creating a transaction. */
export type NewTransaction = Pick<Transaction, "type" | "title" | "note" | "amount" | "date" | "category" | "account">;
/** Fields that may change when editing. */
export type TransactionPatch = Partial<Omit<Transaction, "id" | "createdAt" | "receipt">>;

export type SaveResult = {
  transaction: Transaction;
  /** The transaction was saved, but the receipt file couldn't be. Show this to the user. */
  receiptError?: string;
};

type Store = {
  transactions: Transaction[];
  ready: boolean;
  /** Set when the list couldn't be loaded. */
  error: string | null;
  now: Date;
  reload: () => Promise<void>;
  addTransaction: (input: NewTransaction, file?: File | null) => Promise<SaveResult>;
  updateTransaction: (
    id: string,
    patch: TransactionPatch,
    receipt?: { file?: File | null; remove?: boolean },
  ) => Promise<SaveResult>;
  deleteTransaction: (id: string) => Promise<void>;
};

const Ctx = createContext<Store | null>(null);

async function uploadReceipt(id: string, file: File): Promise<{ transaction?: Transaction; error?: string }> {
  const form = new FormData();
  form.append("file", file);
  try {
    const { transaction } = await api<{ transaction: Transaction }>(`/api/transactions/${id}/receipt`, { form });
    return { transaction };
  } catch (err) {
    return { error: err instanceof ApiClientError ? err.message : "The receipt couldn't be uploaded." };
  }
}

export function TransactionsProvider({ children }: { children: ReactNode }) {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const reload = useCallback(async () => {
    try {
      const data = await api<{ transactions: Transaction[] }>("/api/transactions");
      setTransactions(data.transactions);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't load your transactions.");
    } finally {
      setNow(new Date());
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const upsert = useCallback((t: Transaction) => {
    setTransactions((prev) => (prev.some((p) => p.id === t.id) ? prev.map((p) => (p.id === t.id ? t : p)) : [...prev, t]));
    setNow(new Date());
  }, []);

  const addTransaction = useCallback(
    async (input: NewTransaction, file?: File | null): Promise<SaveResult> => {
      const { transaction } = await api<{ transaction: Transaction }>("/api/transactions", { body: input });
      let final = transaction;
      let receiptError: string | undefined;
      if (file) {
        const res = await uploadReceipt(transaction.id, file);
        if (res.transaction) final = res.transaction;
        else receiptError = res.error;
      }
      upsert(final);
      return { transaction: final, receiptError };
    },
    [upsert],
  );

  const updateTransaction = useCallback(
    async (id: string, patch: TransactionPatch, receipt?: { file?: File | null; remove?: boolean }): Promise<SaveResult> => {
      let { transaction: final } = await api<{ transaction: Transaction }>(`/api/transactions/${id}`, {
        method: "PATCH",
        body: patch,
      });
      let receiptError: string | undefined;
      if (receipt?.file) {
        const res = await uploadReceipt(id, receipt.file);
        if (res.transaction) final = res.transaction;
        else receiptError = res.error;
      } else if (receipt?.remove) {
        try {
          final = (await api<{ transaction: Transaction }>(`/api/transactions/${id}/receipt`, { method: "DELETE" })).transaction;
        } catch (err) {
          receiptError = err instanceof ApiClientError ? err.message : "The receipt couldn't be removed.";
        }
      }
      upsert(final);
      return { transaction: final, receiptError };
    },
    [upsert],
  );

  const deleteTransaction = useCallback(async (id: string) => {
    await api(`/api/transactions/${id}`, { method: "DELETE" });
    setTransactions((prev) => prev.filter((t) => t.id !== id));
    setNow(new Date());
  }, []);

  const value = useMemo(
    () => ({ transactions, ready, error, now, reload, addTransaction, updateTransaction, deleteTransaction }),
    [transactions, ready, error, now, reload, addTransaction, updateTransaction, deleteTransaction],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTransactions(): Store {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useTransactions must be used inside <TransactionsProvider>");
  return ctx;
}
