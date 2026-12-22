"use client";

import { useMemo, useState } from "react";
import { useShell } from "@/components/AppShell";
import BudgetDialog from "@/components/budgets/BudgetDialog";
import { BudgetsIcon } from "@/components/app-icons";
import { CategoryIcon } from "@/components/dashboard/categoryIcon";
import { useBudgets } from "@/lib/budgets-store";
import { useCategories } from "@/lib/categories-store";
import type { BudgetState, BudgetStatus } from "@/lib/finance";
import { formatVnd } from "@/lib/format";

const BADGE: Record<BudgetState, { label: string; cls: string }> = {
  on_track: { label: "On track", cls: "bg-accent-50 text-accent-700" },
  near_limit: { label: "Near limit", cls: "bg-amber-50 text-amber-700" },
  at_limit: { label: "At limit", cls: "bg-amber-50 text-amber-700" },
  over: { label: "Over budget", cls: "bg-red-50 text-red-600" },
};

const card = "rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const primaryBtn =
  "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500";

function Bar({ ratio, over, label }: { ratio: number; over: boolean; label: string }) {
  const pct = Math.min(100, Math.round(ratio * 100));
  return (
    <div className="h-2 overflow-hidden rounded-full bg-ink-100" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <div className={`h-full rounded-full transition-all duration-500 ${over ? "bg-red-600" : "bg-accent-600"}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export default function BudgetsPage() {
  const { summary: s, showToast } = useShell();
  const { budgets } = useBudgets();
  const { expense, nameOf } = useCategories();
  const [dialog, setDialog] = useState<{ edit?: BudgetStatus } | null>(null);

  // Cards follow the category order used everywhere else, not the order the budgets were created in.
  const ordered = useMemo(
    () => [...s.budgets].sort((a, b) => expense.findIndex((c) => c.id === a.category) - expense.findIndex((c) => c.id === b.category)),
    [s.budgets, expense],
  );
  const spentByCategory = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of s.byCategory) m[c.category] = c.amount;
    return m;
  }, [s.byCategory]);

  const overs = ordered.filter((b) => b.state === "over");
  const atLimit = ordered.filter((b) => b.state === "at_limit").length;
  const nearLimit = ordered.filter((b) => b.state === "near_limit").length;
  const combinedOver = s.budgetRemaining < 0;
  const allTaken = budgets.length >= expense.length;

  const counts = [
    `${ordered.length} category ${ordered.length === 1 ? "budget" : "budgets"}`,
    overs.length ? `${overs.length} over budget` : null,
    atLimit ? `${atLimit} at limit` : null,
    nearLimit ? `${nearLimit} near limit` : null,
  ].filter(Boolean);

  // 3 cards per row; a last row of two shares the width, a last row of one takes it all (as in the design).
  const spanFor = (i: number) => {
    const rest = ordered.length % 3;
    const lastRowStart = ordered.length - rest;
    if (rest === 2 && i >= lastRowStart) return "lg:col-span-3";
    if (rest === 1 && i >= lastRowStart) return "lg:col-span-6";
    return "lg:col-span-2";
  };

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Budgets</h1>
        <p className="mt-1 text-sm text-ink-500">Set personal limits and keep each category in view.</p>
      </div>

      {ordered.length === 0 ? (
        <section className={`${card} px-6 py-14 text-center`} aria-labelledby="empty-heading">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600">
            <BudgetsIcon className="h-6 w-6" />
          </div>
          <h2 id="empty-heading" className="mt-4 text-base font-semibold text-ink-900">
            No budgets yet
          </h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-ink-500">Create a monthly limit for a category like Food & drinks, and SpendWise will show how much is left as you spend.</p>
          <button type="button" onClick={() => setDialog({})} className={`${primaryBtn} mt-5`}>
            Create budget
          </button>
        </section>
      ) : (
        <>
          <section className={`${card} p-5 sm:p-6`} aria-labelledby="summary-heading">
            <h2 id="summary-heading" className="text-[15px] font-semibold text-ink-900">
              {s.monthLabel}
            </h2>
            <p className="mt-0.5 text-xs text-ink-500">
              {formatVnd(s.budgetedSpend)} spent / {formatVnd(s.totalLimit)} combined limit
            </p>
            <p className={`mt-4 text-2xl font-semibold tracking-tight tabular-nums ${combinedOver ? "text-red-600" : "text-ink-900"}`}>
              {combinedOver ? `${formatVnd(-s.budgetRemaining)} over` : `${formatVnd(s.budgetRemaining)} remaining`}
            </p>
            <div className="mt-3">
              <Bar ratio={s.totalLimit ? s.budgetedSpend / s.totalLimit : 0} over={combinedOver} label="Combined budget used" />
            </div>
            <p className="mt-3 text-xs text-ink-500">{counts.join(" · ")}</p>
            <button type="button" onClick={() => setDialog({})} disabled={allTaken} title={allTaken ? "Every category already has a budget" : undefined} className={`${primaryBtn} mt-4`}>
              <span aria-hidden="true" className="text-base leading-none">+</span> Create budget
            </button>
          </section>

          {overs.map((b) => (
            <div key={b.id} role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              <p className="font-semibold">
                {nameOf(b.category)} is {formatVnd(b.over)} over budget.
              </p>
              <p className="mt-0.5">
                You&apos;ve spent {formatVnd(b.spent)} against a {formatVnd(b.limit)} limit. Review your {nameOf(b.category).toLowerCase()} spending before adding more.
              </p>
            </div>
          ))}

          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
            {ordered.map((b, i) => {
              const over = b.state === "over";
              const badge = BADGE[b.state];
              return (
                <li key={b.id} className={`${card} p-5 ${spanFor(i)}`}>
                  <h3 className="text-[15px] font-semibold text-ink-900">{nameOf(b.category)}</h3>
                  <div className="mt-2 flex items-center gap-2">
                    <CategoryIcon category={b.category} className="h-4 w-4 text-accent-600" />
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>{badge.label}</span>
                  </div>
                  <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums text-ink-900">{formatVnd(b.spent)}</p>
                  <p className="mt-0.5 text-xs text-ink-500">
                    spent / {formatVnd(b.limit)} limit
                  </p>
                  <p className={`mt-1 text-xs font-semibold ${over ? "text-red-600" : b.state === "on_track" ? "text-accent-700" : "text-amber-700"}`}>
                    {over ? `${formatVnd(b.over)} over budget` : `${formatVnd(b.limit - b.spent)} remaining`}
                  </p>
                  <div className="mt-3">
                    <Bar ratio={b.ratio} over={over} label={`${nameOf(b.category)} budget used`} />
                  </div>
                  <button
                    type="button"
                    onClick={() => setDialog({ edit: b })}
                    aria-label={`Edit ${nameOf(b.category)} budget`}
                    className="mt-4 h-10 w-full rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
                  >
                    Edit budget
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-ink-500">Only posted (confirmed) expenses count. Receipt drafts are excluded until you confirm them.</p>
        </>
      )}

      {dialog && (
        <BudgetDialog
          key={dialog.edit?.id ?? "new"}
          editing={dialog.edit}
          spentByCategory={spentByCategory}
          monthLabel={s.monthLabel}
          onClose={() => setDialog(null)}
          onToast={showToast}
        />
      )}
    </div>
  );
}
