"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useShell } from "@/components/AppShell";
import AccountDialog from "@/components/accounts/AccountDialog";
import AccountIcon from "@/components/accounts/AccountIcon";
import { accountSubtitle } from "@/components/accounts/accountSubtitle";
import TransferDialog from "@/components/accounts/TransferDialog";
import ConfirmDialog from "@/components/ConfirmDialog";
import { PlusIcon, TrashIcon } from "@/components/app-icons";
import { ApiClientError } from "@/lib/api";
import { useAccounts } from "@/lib/accounts-store";
import type { Transfer } from "@/lib/data";
import { accountBalances, reconcile } from "@/lib/finance";
import { formatDate, formatVnd, toISODate } from "@/lib/format";
import { useGoals } from "@/lib/goals-store";
import { useTransactions } from "@/lib/store";

const card = "rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const primaryBtn =
  "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200";
const outlineBtn =
  "inline-flex h-10 items-center justify-center rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200";

export default function AccountsPage() {
  const { showToast } = useShell();
  const { accounts, transfers, nameOf, deleteTransfer } = useAccounts();
  const { transactions, now } = useTransactions();
  const { goals } = useGoals();
  const [dialog, setDialog] = useState<"add" | "transfer" | null>(null);
  const [removing, setRemoving] = useState<Transfer | null>(null);
  const [busy, setBusy] = useState(false);

  const balances = useMemo(() => accountBalances(accounts, transfers, transactions), [accounts, transfers, transactions]);
  const rec = useMemo(() => reconcile(accounts, transfers, transactions, now), [accounts, transfers, transactions, now]);
  const total = accounts.reduce((sum, a) => sum + (balances.get(a.id)?.balance ?? 0), 0);
  const earmarked = goals.reduce((sum, g) => sum + g.saved, 0);
  const today = formatDate(toISODate(now));

  async function onDeleteTransfer() {
    if (!removing) return;
    setBusy(true);
    try {
      await deleteTransfer(removing.id);
      showToast("Transfer deleted", `${formatVnd(removing.amount)} is back in ${nameOf(removing.from)}. Your total balance is unchanged.`);
      setRemoving(null);
    } catch (err) {
      showToast("Couldn't delete the transfer", err instanceof ApiClientError ? err.message : "Please try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Accounts</h1>
        <p className="mt-1 text-sm text-ink-500">Cash, bank and e-wallet. Only your own balances.</p>
      </div>

      <section className={`${card} flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6`} aria-labelledby="total-heading">
        <div>
          <h2 id="total-heading" className="text-sm font-medium text-ink-500">
            Total balance
          </h2>
          <p className="mt-0.5 text-xs text-ink-500">
            As of {today} · {accounts.length} manually tracked {accounts.length === 1 ? "account" : "accounts"}
          </p>
          <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums text-ink-900" data-testid="total-balance">
            {formatVnd(total)}
          </p>
        </div>
        <button type="button" onClick={() => setDialog("add")} className={primaryBtn}>
          <PlusIcon className="h-4 w-4" />
          Add account
        </button>
      </section>

      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Your accounts">
        {accounts.map((a) => (
          <li key={a.id} className={`${card} flex flex-col p-5`} data-account={a.id}>
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-50 text-accent-600">
                <AccountIcon kind={a.kind} className="h-5 w-5" />
              </span>
              <h3 className="min-w-0 truncate text-[15px] font-semibold text-ink-900">{a.name}</h3>
            </div>
            <p className="mt-4 text-2xl font-semibold tracking-tight tabular-nums text-ink-900">{formatVnd(balances.get(a.id)?.balance ?? 0)}</p>
            <p className="mt-1 text-xs text-ink-500">{accountSubtitle(a)}</p>
            <p className="text-xs text-ink-400">Manual account</p>
            <Link href={`/accounts/${a.id}`} aria-label={`View account ${a.name}`} className={`${outlineBtn} mt-4`}>
              View account
            </Link>
          </li>
        ))}
      </ul>

      <section className={`${card} p-5 sm:p-6`} aria-labelledby="rec-heading">
        <h2 id="rec-heading" className="text-[15px] font-semibold text-ink-900">
          {rec.monthLabel.split(" ")[0]} balance reconciliation
        </h2>
        <p className="mt-0.5 text-xs text-ink-500">Transfers don&apos;t change your total.</p>
        <dl className="mt-4 space-y-2 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-ink-500">Opening balance · {rec.startLabel}</dt>
            <dd className="tabular-nums text-ink-900">{formatVnd(rec.opening)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-ink-500">Recorded income</dt>
            <dd className="tabular-nums text-accent-700">+{formatVnd(rec.income)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-ink-500">Confirmed expenses</dt>
            <dd className="tabular-nums text-ink-900">−{formatVnd(rec.expenses)}</dd>
          </div>
          <div className="flex justify-between gap-3 border-t border-ink-100 pt-2 font-semibold">
            <dt className="text-ink-900">Current balance</dt>
            <dd className="tabular-nums text-ink-900" data-testid="rec-current">
              {formatVnd(rec.current)}
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-ink-500">
          {rec.current === total ? "This matches the sum of your accounts." : `Your accounts add up to ${formatVnd(total)}, which differs from this by ${formatVnd(Math.abs(total - rec.current))}.`}
        </p>
        <p className="mt-1 text-xs text-ink-500">Starting balances you entered: {accounts.map((a) => `${a.name} ${formatVnd(a.opening)}`).join("; ")}.</p>
        <p className="mt-1 text-xs text-ink-500">Receipt drafts aren&apos;t counted until you confirm them.</p>
      </section>

      <section className={`${card} p-5 sm:p-6`} aria-labelledby="tr-heading">
        <h2 id="tr-heading" className="text-[15px] font-semibold text-ink-900">
          Internal transfers
        </h2>
        <p className="mt-0.5 text-xs text-ink-500">Excluded from income, expenses and spending charts.</p>
        {rec.transfers.length === 0 ? (
          <p className="mt-4 text-sm text-ink-500">No transfers in {rec.monthLabel.split(" ")[0]} yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink-100" aria-label="Transfers this month">
            {rec.transfers.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <p className="min-w-0 text-ink-900">
                  <span className="tabular-nums text-ink-500">{formatDate(t.date).slice(0, 6)}</span> · {nameOf(t.from)} → {nameOf(t.to)} ·{" "}
                  <span className="tabular-nums">{formatVnd(t.amount)}</span>
                  {t.note && <span className="text-ink-500"> · {t.note}</span>}
                </p>
                <button
                  type="button"
                  onClick={() => setRemoving(t)}
                  aria-label={`Delete transfer of ${formatVnd(t.amount)} from ${nameOf(t.from)} to ${nameOf(t.to)}`}
                  className="shrink-0 rounded-lg p-1.5 text-ink-400 hover:bg-red-50 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300"
                >
                  <TrashIcon className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-ink-500">
          {rec.expensesByAccount.map((e) => `${nameOf(e.id)} expenses: ${formatVnd(e.amount)}`).join(" · ")}
        </p>
        <button type="button" onClick={() => setDialog("transfer")} className={`${outlineBtn} mt-4`} disabled={accounts.length < 2}>
          Transfer between accounts
        </button>
        {accounts.length < 2 && <p className="mt-2 text-xs text-ink-500">Add a second account to move money between accounts.</p>}
      </section>

      <section className={`${card} p-5 sm:p-6`} aria-labelledby="sav-heading">
        <h2 id="sav-heading" className="text-[15px] font-semibold text-ink-900">
          Savings within your balances
        </h2>
        <p className="mt-1 text-sm text-ink-500">
          {earmarked > 0
            ? `${formatVnd(earmarked)} is earmarked for your saving goals. This is part of your balances, not additional money.`
            : "You haven't earmarked any savings for goals yet. Savings you add to a goal stay part of your balances, not additional money."}
        </p>
      </section>

      {dialog === "add" && <AccountDialog onClose={() => setDialog(null)} onToast={showToast} />}
      {dialog === "transfer" && <TransferDialog onClose={() => setDialog(null)} onToast={showToast} />}
      {removing && (
        <ConfirmDialog
          title="Delete this transfer?"
          body={`${formatVnd(removing.amount)} will no longer be moved from ${nameOf(removing.from)} to ${nameOf(removing.to)}. Both balances go back to what they were before. Your total balance is unchanged.`}
          confirmLabel="Delete transfer"
          busy={busy}
          onConfirm={() => void onDeleteTransfer()}
          onCancel={() => !busy && setRemoving(null)}
        />
      )}
    </div>
  );
}
