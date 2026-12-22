"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiClientError } from "./api";
import type { Account, AccountId, AccountKind, Transfer } from "./data";

export type AccountForm = { name: string; kind: AccountKind; last4: string; opening: number };
export type TransferForm = { from: AccountId; to: AccountId; amount: number; date: string; note: string };

/** The logged-in user's accounts and transfers. Changes are saved on the server first, then reflected here. */
type Store = {
  accounts: Account[];
  transfers: Transfer[];
  ready: boolean;
  error: string | null;
  reload: () => Promise<void>;
  /** Name of an account for display; falls back to a neutral word if it isn't known. */
  nameOf: (id: AccountId) => string;
  createAccount: (form: AccountForm) => Promise<Account>;
  updateAccount: (id: AccountId, form: AccountForm) => Promise<Account>;
  deleteAccount: (id: AccountId) => Promise<void>;
  createTransfer: (form: TransferForm) => Promise<Transfer>;
  deleteTransfer: (id: string) => Promise<void>;
};

const Ctx = createContext<Store | null>(null);

export function AccountsProvider({ children }: { children: ReactNode }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await api<{ accounts: Account[]; transfers: Transfer[] }>("/api/accounts");
      setAccounts(data.accounts);
      setTransfers(data.transfers);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't load your accounts.");
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const nameOf = useCallback((id: AccountId) => accounts.find((a) => a.id === id)?.name ?? "Unknown account", [accounts]);

  const body = (f: AccountForm) => ({ name: f.name, kind: f.kind, last4: f.kind === "cash" ? "" : f.last4, opening: f.opening });

  const createAccount = useCallback(async (f: AccountForm) => {
    const { account } = await api<{ account: Account }>("/api/accounts", { body: body(f) });
    setAccounts((prev) => [...prev, account]);
    return account;
  }, []);

  const updateAccount = useCallback(async (id: AccountId, f: AccountForm) => {
    const { account } = await api<{ account: Account }>(`/api/accounts/${id}`, { method: "PATCH", body: body(f) });
    setAccounts((prev) => prev.map((a) => (a.id === id ? account : a)));
    return account;
  }, []);

  const deleteAccount = useCallback(async (id: AccountId) => {
    await api(`/api/accounts/${id}`, { method: "DELETE" });
    setAccounts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const createTransfer = useCallback(async (f: TransferForm) => {
    const { transfer } = await api<{ transfer: Transfer }>("/api/transfers", { body: f });
    setTransfers((prev) => [transfer, ...prev]);
    return transfer;
  }, []);

  const deleteTransfer = useCallback(async (id: string) => {
    await api(`/api/transfers/${id}`, { method: "DELETE" });
    setTransfers((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const value = useMemo(
    () => ({ accounts, transfers, ready, error, reload, nameOf, createAccount, updateAccount, deleteAccount, createTransfer, deleteTransfer }),
    [accounts, transfers, ready, error, reload, nameOf, createAccount, updateAccount, deleteAccount, createTransfer, deleteTransfer],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAccounts(): Store {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAccounts must be used inside <AccountsProvider>");
  return ctx;
}
