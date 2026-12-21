"use client";

import { useMemo, useState } from "react";
import { useShell } from "@/components/AppShell";
import { GoalsIcon, PlusIcon } from "@/components/app-icons";
import GoalDialog from "@/components/goals/GoalDialog";
import GoalRing from "@/components/goals/GoalRing";
import SavingsDialog from "@/components/goals/SavingsDialog";
import type { Goal } from "@/lib/data";
import { formatDate, formatVnd, monthShort } from "@/lib/format";
import { goalProgress, type GoalProgress } from "@/lib/goals";
import { useGoals } from "@/lib/goals-store";

const card = "rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const primaryBtn =
  "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500";
const outlineBtn =
  "inline-flex h-10 items-center justify-center rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200";

/** "Sep–Dec" (with years when the savings span more than one). */
function span(first: string | null, last: string | null): string {
  if (!first || !last) return "";
  const [fy, fm] = first.split("-").map(Number);
  const [ly, lm] = last.split("-").map(Number);
  if (fy === ly && fm === lm) return `${monthShort(lm - 1)}`;
  return fy === ly ? `${monthShort(fm - 1)}–${monthShort(lm - 1)}` : `${monthShort(fm - 1)} ${fy}–${monthShort(lm - 1)} ${ly}`;
}

function GoalCard({ g, onAdd, onEdit }: { g: GoalProgress; onAdd: () => void; onEdit: () => void }) {
  const reached = g.state === "reached";
  const overdue = g.state === "overdue";
  return (
    <li className={`${card} flex flex-col p-5 sm:p-6`}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-[15px] font-semibold text-ink-900">{g.name}</h3>
        {reached && <span className="rounded-full bg-accent-50 px-2 py-0.5 text-[11px] font-semibold text-accent-700">Goal reached</span>}
        {overdue && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Deadline passed</span>}
      </div>
      <div className="mt-4 flex items-center gap-4">
        <GoalRing pct={g.pct} reached={reached} />
        <div className="min-w-0">
          <p className="text-2xl font-semibold tracking-tight tabular-nums text-ink-900">{formatVnd(g.saved)}</p>
          <p className="text-xs text-ink-500">saved of {formatVnd(g.target)}</p>
        </div>
      </div>
      <p className="mt-4 text-xs text-ink-500">Deadline: {formatDate(g.deadline)}</p>
      <p className="mt-0.5 text-xs text-ink-500">{reached ? "Fully saved" : `${formatVnd(g.left)} left to save`}</p>

      <div className={`mt-4 rounded-xl px-3.5 py-3 ${overdue ? "bg-amber-50" : "bg-accent-50"}`}>
        {reached ? (
          <p className="text-sm font-semibold text-accent-700">You&apos;ve saved the full amount.</p>
        ) : overdue ? (
          <p className="text-sm font-semibold text-amber-800">{formatVnd(g.left)} still to save. Move the deadline to get a monthly plan.</p>
        ) : (
          <p className="text-sm font-semibold tabular-nums text-accent-700">{formatVnd(g.suggested)} / month suggested</p>
        )}
        <p className="mt-0.5 text-xs text-ink-500">
          {g.contributionCount === 0 ? "No contributions yet" : `${g.contributionCount} ${g.contributionCount === 1 ? "contribution" : "contributions"} · ${span(g.firstContributionDate, g.lastContributionDate)}`}
        </p>
      </div>

      <div className="mt-auto grid grid-cols-1 gap-2.5 pt-4">
        <button type="button" onClick={onAdd} disabled={reached} aria-label={`Add savings to ${g.name}`} className={primaryBtn}>
          Add savings
        </button>
        <button type="button" onClick={onEdit} aria-label={`Edit ${g.name} goal`} className={outlineBtn}>
          Edit goal
        </button>
      </div>
    </li>
  );
}

export default function GoalsPage() {
  const { showToast } = useShell();
  const { goals } = useGoals();
  const [dialog, setDialog] = useState<{ kind: "create" } | { kind: "edit"; goal: Goal } | { kind: "add"; goalId: string } | null>(null);

  const now = useMemo(() => new Date(), []);
  const progress = useMemo(() => goals.map((g) => goalProgress(g, now)), [goals, now]);
  const saved = goals.reduce((a, g) => a + g.saved, 0);
  const combined = goals.reduce((a, g) => a + g.target, 0);
  const adding = dialog?.kind === "add" ? progress.find((p) => p.id === dialog.goalId) : undefined;

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Goals</h1>
        <p className="mt-1 text-sm text-ink-500">Give your savings a purpose, one milestone at a time.</p>
      </div>

      {goals.length === 0 ? (
        <section className={`${card} px-6 py-14 text-center`} aria-labelledby="empty-heading">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600">
            <GoalsIcon className="h-6 w-6" />
          </div>
          <h2 id="empty-heading" className="mt-4 text-base font-semibold text-ink-900">
            No saving goals yet
          </h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-ink-500">Create a goal like an emergency fund or a new laptop, set a deadline, and add savings as you go.</p>
          <button type="button" onClick={() => setDialog({ kind: "create" })} className={`${primaryBtn} mt-5`}>
            Create goal
          </button>
        </section>
      ) : (
        <>
          <section className={`${card} p-5 sm:p-6`} aria-labelledby="goals-summary">
            <h2 id="goals-summary" className="text-[15px] font-semibold text-ink-900">
              Your saving goals
            </h2>
            <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums text-ink-900">{formatVnd(saved)} saved</p>
            <p className="mt-0.5 text-xs text-ink-500">
              Across {goals.length} {goals.length === 1 ? "goal" : "goals"} · {formatVnd(combined)} combined target
            </p>
            <button type="button" onClick={() => setDialog({ kind: "create" })} className={`${primaryBtn} mt-4`}>
              <PlusIcon className="h-4 w-4" /> Create goal
            </button>
          </section>

          <div role="note" className="rounded-xl border border-accent-100 bg-accent-50 px-4 py-3 text-sm text-accent-800">
            <p className="font-semibold">Savings are earmarked, not extra money.</p>
            <p className="mt-0.5">Your goals are allocations within your account balances. They are not counted again in your total balance.</p>
          </div>

          <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {progress.map((g) => (
              <GoalCard key={g.id} g={g} onAdd={() => setDialog({ kind: "add", goalId: g.id })} onEdit={() => setDialog({ kind: "edit", goal: goals.find((x) => x.id === g.id) as Goal })} />
            ))}
          </ul>
        </>
      )}

      {dialog?.kind === "create" && <GoalDialog onClose={() => setDialog(null)} onToast={showToast} />}
      {dialog?.kind === "edit" && <GoalDialog key={dialog.goal.id} editing={dialog.goal} onClose={() => setDialog(null)} onToast={showToast} />}
      {adding && <SavingsDialog key={adding.id} goal={adding} onClose={() => setDialog(null)} onToast={showToast} />}
    </div>
  );
}
