"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiClientError } from "./api";
import type { Goal, GoalContribution } from "./data";

/** The logged-in user's saving goals. Every change is saved on the server first, then reflected here. */
type Store = {
  goals: Goal[];
  ready: boolean;
  error: string | null;
  reload: () => Promise<void>;
  createGoal: (f: { name: string; target: number; deadline: string }) => Promise<Goal>;
  updateGoal: (id: string, f: { name: string; target: number; deadline: string }) => Promise<Goal>;
  deleteGoal: (id: string) => Promise<void>;
  addSavings: (id: string, f: { amount: number; date: string; note: string }) => Promise<Goal>;
  loadContributions: (id: string) => Promise<GoalContribution[]>;
  removeContribution: (goalId: string, contributionId: string) => Promise<Goal>;
};

const Ctx = createContext<Store | null>(null);

export function GoalsProvider({ children }: { children: ReactNode }) {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const replace = useCallback((g: Goal) => setGoals((prev) => prev.map((x) => (x.id === g.id ? g : x))), []);
  const byDeadline = (a: Goal, b: Goal) => a.deadline.localeCompare(b.deadline) || a.name.localeCompare(b.name);

  const reload = useCallback(async () => {
    try {
      const data = await api<{ goals: Goal[] }>("/api/goals");
      setGoals(data.goals);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't load your saving goals.");
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const createGoal = useCallback(async (f: { name: string; target: number; deadline: string }) => {
    const { goal } = await api<{ goal: Goal }>("/api/goals", { body: f });
    setGoals((prev) => [...prev, goal].sort(byDeadline));
    return goal;
  }, []);

  const updateGoal = useCallback(async (id: string, f: { name: string; target: number; deadline: string }) => {
    const { goal } = await api<{ goal: Goal }>(`/api/goals/${id}`, { method: "PATCH", body: f });
    setGoals((prev) => prev.map((x) => (x.id === id ? goal : x)).sort(byDeadline));
    return goal;
  }, []);

  const deleteGoal = useCallback(async (id: string) => {
    await api(`/api/goals/${id}`, { method: "DELETE" });
    setGoals((prev) => prev.filter((g) => g.id !== id));
  }, []);

  const addSavings = useCallback(
    async (id: string, f: { amount: number; date: string; note: string }) => {
      const { goal } = await api<{ goal: Goal }>(`/api/goals/${id}/contributions`, { body: f });
      replace(goal);
      return goal;
    },
    [replace],
  );

  const loadContributions = useCallback(async (id: string) => (await api<{ contributions: GoalContribution[] }>(`/api/goals/${id}/contributions`)).contributions, []);

  const removeContribution = useCallback(
    async (goalId: string, contributionId: string) => {
      const { goal } = await api<{ goal: Goal }>(`/api/goals/${goalId}/contributions/${contributionId}`, { method: "DELETE" });
      replace(goal);
      return goal;
    },
    [replace],
  );

  const value = useMemo(
    () => ({ goals, ready, error, reload, createGoal, updateGoal, deleteGoal, addSavings, loadContributions, removeContribution }),
    [goals, ready, error, reload, createGoal, updateGoal, deleteGoal, addSavings, loadContributions, removeContribution],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useGoals(): Store {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useGoals must be used inside <GoalsProvider>");
  return ctx;
}
