"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiClientError } from "./api";
import type { Budget, CategoryId } from "./data";

/** The logged-in user's monthly budgets. Changes are saved on the server first, then reflected here. */
type Store = {
  budgets: Budget[];
  ready: boolean;
  error: string | null;
  reload: () => Promise<void>;
  createBudget: (category: CategoryId, limit: number) => Promise<Budget>;
  updateBudget: (id: string, limit: number) => Promise<Budget>;
  deleteBudget: (id: string) => Promise<void>;
};

const Ctx = createContext<Store | null>(null);

export function BudgetsProvider({ children }: { children: ReactNode }) {
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await api<{ budgets: Budget[] }>("/api/budgets");
      setBudgets(data.budgets);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't load your budgets.");
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const createBudget = useCallback(async (category: CategoryId, limit: number) => {
    const { budget } = await api<{ budget: Budget }>("/api/budgets", { body: { category, limit } });
    setBudgets((prev) => [...prev, budget]);
    return budget;
  }, []);

  const updateBudget = useCallback(async (id: string, limit: number) => {
    const { budget } = await api<{ budget: Budget }>(`/api/budgets/${id}`, { method: "PATCH", body: { limit } });
    setBudgets((prev) => prev.map((b) => (b.id === id ? budget : b)));
    return budget;
  }, []);

  const deleteBudget = useCallback(async (id: string) => {
    await api(`/api/budgets/${id}`, { method: "DELETE" });
    setBudgets((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const value = useMemo(
    () => ({ budgets, ready, error, reload, createBudget, updateBudget, deleteBudget }),
    [budgets, ready, error, reload, createBudget, updateBudget, deleteBudget],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBudgets(): Store {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useBudgets must be used inside <BudgetsProvider>");
  return ctx;
}
