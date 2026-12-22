"use client";

import { useCategories } from "@/lib/categories-store";
import { useMemo, useState } from "react";
import { useShell } from "@/components/AppShell";
import CategoryDonut from "@/components/analytics/CategoryDonut";
import { AnalyticsIcon, ChevronDownIcon } from "@/components/app-icons";
import Card from "@/components/dashboard/Card";
import { IncomeExpenseChartView } from "@/components/dashboard/IncomeExpenseChart";
import { analyze, monthChoices, type MonthStats } from "@/lib/analytics";
import { formatVnd } from "@/lib/format";
import { useTransactions } from "@/lib/store";

const card = "rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";

/** "−480,000đ (−10%)": a real minus sign so it can't be mistaken for a hyphen. */
function signed(amount: number, pct: number | null): string {
  const sign = amount < 0 ? "−" : amount > 0 ? "+" : "";
  const p = pct === null ? "" : ` (${pct < 0 ? "−" : pct > 0 ? "+" : ""}${Math.abs(pct)}%)`;
  return `${sign}${formatVnd(amount)}${p}`;
}

function MonthBox({ m, so }: { m: MonthStats; so?: boolean }) {
  return (
    <div className="rounded-xl border border-ink-200 p-4">
      <h3 className="text-[15px] font-semibold text-ink-900">
        {m.label}
        {so && " · so far"}
      </h3>
      {m.hasData ? (
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-ink-500">Income</dt>
            <dd className="tabular-nums text-ink-900">{formatVnd(m.income)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-ink-500">Expenses</dt>
            <dd className="tabular-nums text-ink-900">{formatVnd(m.expenses)}</dd>
          </div>
          <div className="flex justify-between gap-3 border-t border-ink-100 pt-2">
            <dt className="font-medium text-ink-700">Net income</dt>
            <dd className={`font-semibold tabular-nums ${m.net < 0 ? "text-red-600" : "text-ink-900"}`}>{m.net < 0 ? "−" : ""}{formatVnd(m.net)}</dd>
          </div>
        </dl>
      ) : (
        <p className="mt-3 text-sm text-ink-500">No confirmed transactions in this month.</p>
      )}
    </div>
  );
}

export default function AnalyticsPage() {
  const { nameOf } = useCategories();
  const { transactions, now } = useTransactions();
  const { openAdd } = useShell();
  const choices = useMemo(() => monthChoices(transactions, now), [transactions, now]);
  const [picked, setPicked] = useState<string | null>(null);
  const key = picked && choices.some((c) => c.key === picked) ? picked : choices[0].key;
  const a = useMemo(() => analyze(transactions, key, now), [transactions, key, now]);
  const { selected: sel, previous: prev } = a;
  const anyData = useMemo(() => transactions.some((t) => t.status === "confirmed"), [transactions]);

  const shortName = sel.label.split(" ")[0];
  const prevName = prev.label.split(" ")[0];
  const exp = a.expenseChange;

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Analytics</h1>
        <p className="mt-1 text-sm text-ink-500">See the patterns in your recorded spending.</p>
      </div>

      {!anyData ? (
        <section className={`${card} px-6 py-14 text-center`} aria-labelledby="empty-heading">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600">
            <AnalyticsIcon className="h-6 w-6" />
          </div>
          <h2 id="empty-heading" className="mt-4 text-base font-semibold text-ink-900">
            No analytics yet
          </h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-ink-500">Once you record some confirmed transactions, your spending patterns show up here.</p>
          <button
            type="button"
            onClick={openAdd}
            className="mt-5 inline-flex h-10 items-center rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
          >
            Add transaction
          </button>
        </section>
      ) : (
        <>
          <div className="relative">
            <label htmlFor="month" className="sr-only">
              Month
            </label>
            <select
              id="month"
              value={key}
              onChange={(e) => setPicked(e.target.value)}
              className="h-11 w-full appearance-none rounded-xl border border-accent-200 bg-accent-50 px-3.5 pr-10 text-sm font-medium text-accent-800 outline-none transition hover:border-accent-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100"
            >
              {choices.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label} · {c.rangeLabel}
                </option>
              ))}
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-accent-700" />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card title="Category breakdown" subtitle="Confirmed expenses only">
              {a.slices.length === 0 ? (
                <p className="py-10 text-center text-sm text-ink-500">No expenses recorded in {sel.label}.</p>
              ) : (
                <CategoryDonut slices={a.slices} total={sel.expenses} />
              )}
            </Card>

            <IncomeExpenseChartView
              data={{
                months: [prev.shortLabel, sel.shortLabel],
                income: [prev.income, sel.income],
                expenses: [prev.expenses, sel.expenses],
                subtitle: `${prevName} total → ${shortName}${sel.partial ? " month to date" : " total"}`,
                footnote: sel.partial ? `${shortName} covers ${sel.rangeLabel}, not a completed month.` : `${shortName} is a completed month.`,
              }}
            />
          </div>

          <Card
            title="Month to month comparison"
            subtitle={sel.partial ? `${shortName} is month to date; ${prevName} is a completed month.` : `${shortName} and ${prevName} are both completed months.`}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <MonthBox m={prev} />
              <MonthBox m={sel} so={sel.partial} />
            </div>
            {exp ? (
              <p className={`mt-4 inline-block rounded-md px-2.5 py-1 text-xs font-semibold ${exp.amount > 0 ? "bg-amber-50 text-amber-700" : "bg-accent-50 text-accent-700"}`}>
                Expenses: {signed(exp.amount, exp.pct)}
                {sel.partial ? " so far" : ""}
              </p>
            ) : (
              <p className="mt-4 text-xs text-ink-500">There are no confirmed transactions in {prev.label} to compare with.</p>
            )}
            <p className="mt-2 text-[11px] text-ink-500">
              {sel.partial ? "This compares recorded totals, not equivalent time periods. No full month forecast is implied." : "This compares recorded totals for two completed months."}
            </p>
          </Card>

          <Card title="Top merchants" subtitle={`${shortName} confirmed expenses · ranked by amount`}>
            {a.merchants.length === 0 ? (
              <p className="py-6 text-center text-sm text-ink-500">No expenses recorded in {sel.label}.</p>
            ) : (
              <>
                <ol className="divide-y divide-ink-100">
                  {a.merchants.slice(0, 10).map((m, i) => (
                    <li key={m.name} className="flex items-center justify-between gap-4 py-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="w-5 shrink-0 text-right text-xs tabular-nums text-ink-400">{i + 1}</span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink-900">{m.name}</p>
                          <p className="text-xs text-ink-500">
                            {nameOf(m.category)} · {m.count} {m.count === 1 ? "transaction" : "transactions"}
                          </p>
                        </div>
                      </div>
                      <p className="shrink-0 text-sm font-semibold tabular-nums text-ink-900">{formatVnd(m.amount)}</p>
                    </li>
                  ))}
                </ol>
                {a.merchants.length > 10 && <p className="mt-2 text-[11px] text-ink-500">Showing the top 10 of {a.merchants.length} merchants.</p>}
              </>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
