"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiClientError } from "./api";
import { useBudgets } from "./budgets-store";
import { useTransactions } from "./store";
import type { Category, CategoryIconKey, CategoryId, CategoryType } from "./data";

export type MergePreview = {
  from: Category;
  into: Category;
  confirmedCount: number;
  confirmedAmount: number;
  confirmedThisMonth: number;
  draftCount: number;
  fromBudget: number | null;
  intoBudget: number | null;
  budgetOutcome: "none" | "moves" | "removed";
};

/** The logged-in user's categories. Changes are saved on the server first, then reflected here. */
type Store = {
  categories: Category[];
  expense: Category[];
  income: Category[];
  ready: boolean;
  error: string | null;
  reload: () => Promise<void>;
  byId: (id: CategoryId) => Category | undefined;
  /** Name for display; "Unknown category" if the id isn't known. */
  nameOf: (id: CategoryId) => string;
  createCategory: (input: { name: string; type: CategoryType; icon: CategoryIconKey }) => Promise<Category>;
  updateCategory: (id: CategoryId, input: { name: string; icon: CategoryIconKey }) => Promise<Category>;
  previewMerge: (from: CategoryId, into: CategoryId, today: string) => Promise<MergePreview>;
  /** Carries out the merge, then reloads the transactions and budgets that were changed. */
  merge: (from: CategoryId, into: CategoryId, today: string) => Promise<MergePreview>;
};

const Ctx = createContext<Store | null>(null);

/** Must sit inside the transactions and budgets providers: a merge changes both on the server, so they are reloaded afterwards. */
export function CategoriesProvider({ children }: { children: ReactNode }) {
  const tx = useTransactions();
  const bud = useBudgets();
  const [categories, setCategories] = useState<Category[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await api<{ categories: Category[] }>("/api/categories");
      setCategories(data.categories);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't load your categories.");
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const byId = useCallback((id: CategoryId) => categories.find((c) => c.id === id), [categories]);
  const nameOf = useCallback((id: CategoryId) => categories.find((c) => c.id === id)?.name ?? "Unknown category", [categories]);

  const createCategory = useCallback(async (input: { name: string; type: CategoryType; icon: CategoryIconKey }) => {
    const { category } = await api<{ category: Category }>("/api/categories", { body: input });
    setCategories((prev) => [...prev, category]);
    return category;
  }, []);

  const updateCategory = useCallback(async (id: CategoryId, input: { name: string; icon: CategoryIconKey }) => {
    const { category } = await api<{ category: Category }>(`/api/categories/${id}`, { method: "PATCH", body: input });
    setCategories((prev) => prev.map((c) => (c.id === id ? category : c)));
    return category;
  }, []);

  const previewMerge = useCallback(async (from: CategoryId, into: CategoryId, today: string) => {
    const { merge } = await api<{ merge: MergePreview }>("/api/categories/merge", { body: { from, into, today, dryRun: true } });
    return merge;
  }, []);

  const merge = useCallback(
    async (from: CategoryId, into: CategoryId, today: string) => {
      const { merge: m } = await api<{ merge: MergePreview }>("/api/categories/merge", { body: { from, into, today } });
      setCategories((prev) => prev.filter((c) => c.id !== from));
      await Promise.all([tx.reload(), bud.reload()]); // the merge changed transactions and budgets on the server
      return m;
    },
    [tx.reload, bud.reload], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const value = useMemo(
    () => ({
      categories,
      expense: categories.filter((c) => c.type === "expense"),
      income: categories.filter((c) => c.type === "income"),
      ready,
      error,
      reload,
      byId,
      nameOf,
      createCategory,
      updateCategory,
      previewMerge,
      merge,
    }),
    [categories, ready, error, reload, byId, nameOf, createCategory, updateCategory, previewMerge, merge],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCategories(): Store {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useCategories must be used inside <CategoriesProvider>");
  return ctx;
}
