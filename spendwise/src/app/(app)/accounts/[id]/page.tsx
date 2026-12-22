"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useShell } from "@/components/AppShell";
import AccountDialog from "@/components/accounts/AccountDialog";
import AccountIcon from "@/components/accounts/AccountIcon";
import { accountSubtitle } from "@/components/accounts/accountSubtitle";
import TransferDialog from "@/components/accounts/TransferDialog";
import ConfirmDialog from "@/components/ConfirmDialog";
import Alert from "@/components/Alert";
import { ChevronLeftIcon } from "@/components/app-icons";
import { ApiClientError } from "@/lib/api";
import { useAccounts } from "@/lib/accounts-store";
import { accountBalances } from "@/lib/finance";
import { formatDate, formatSignedVnd, formatVnd } from "@/lib/format";
import { useTransactions } from "@/lib/store";

const card = "rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const outlineBtn =
  "inline-flex h-10 items-center justify-center rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200";

type Activity = { key: string; date: string; sort: number; title: string; sub: string; amount: number; kind: "income" | "expense" | "transfer" };

export default function AccountDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { showToast } = useShell();
  const { accounts, transfers, nameOf, deleteAccount } = useAccounts();
  const { transactions } = useTransactions();
  const [dialog, setDialog] = useState<"edit" | "transfer" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const account = accounts.find((a) => a.id === id);
  const balances = useMemo(() => accountBalances(accounts, transfers, transactions), [accounts, transfers, transactions]);
  const b = account ? balances.get(account.id) : undefined;

  const { activity, drafts } = useMemo(() => {
    const list: Activity[] = [];
    let draftCount = 0;
    for (const t of transactions) {
      if (t.account !== id) continue;
      if (t.status !== "confirmed") {
        draftCount++;
        continue;
      }
      list.push({ key: t.id, date: t.date, sort: t.createdAt, title: t.title, sub: t.type === "income" ? "Income" : "Expense", amount: t.type === "income" ? t.amount : -t.amount, kind: t.type });
    }
    for (const tr of transfers) {
      if (tr.from !== id && tr.to !== id) continue;
      const out = tr.from === id;
      list.push({ key: tr.id, date: tr.date, sort: 0, title: out ? `Transfer to ${nameOf(tr.to)}` : `Transfer from ${nameOf(tr.from)}`, sub: tr.note || "Internal transfer", amount: out ? -tr.amount : tr.amount, kind: "transfer" });
    }
    list.sort((a, c) => (a.date === c.date ? c.sort - a.sort : a.date < c.date ? 1 : -1));
    return { activity: list.slice(0, 10), drafts: draftCount };
  }, [transactions, transfers, id, nameOf]);

  if (!account || !b) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <h1 className="text-xl font-semibold text-ink-900">Account not found</h1>
        <p className="mt-1.5 text-sm text-ink-500">It may have been deleted.</p>
        <Link href="/accounts" className={`${outlineBtn} mt-5`}>
          Back to accounts
        </Link>
      </div>
    );
  }

  async function onDelete() {
    if (!account) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteAccount(account.id);
      showToast("Account deleted", `${account.name} was removed.`);
      router.push("/accounts");
    } catch (err) {
      setConfirmDelete(false);
      setDeleting(false);
      setDeleteError(err instanceof ApiClientError ? err.message : "Couldn't delete the account. Please try again.");
    }
  }

  const rows: [string, string][] = [
    ["Starting balance", formatVnd(b.opening)],
    ["Income", `+${formatVnd(b.income)}`],
    ["Expenses", `−${formatVnd(b.expenses)}`],
    ["Transfers in", `+${formatVnd(b.transfersIn)}`],
    ["Transfers out", `−${formatVnd(b.transfersOut)}`],
  ];

  return (
    <div className="space-y-4 pb-6">
      <Link href="/accounts" className="inline-flex items-center gap-1 text-sm font-medium text-accent-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400">
        <ChevronLeftIcon className="h-4 w-4" />
        Accounts
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent-50 text-accent-600">
            <AccountIcon kind={account.kind} className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-900">{account.name}</h1>
            <p className="text-sm text-ink-500">
              {accountSubtitle(account)} · Manual account
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setDialog("transfer")} className={outlineBtn} disabled={accounts.length < 2}>
            Transfer
          </button>
          <button type="button" onClick={() => setDialog("edit")} className={outlineBtn}>
            Edit account
          </button>
        </div>
      </div>

      {deleteError && <Alert tone="error">{deleteError}</Alert>}

      <section className={`${card} p-5 sm:p-6`} aria-labelledby="bal-heading">
        <h2 id="bal-heading" className="text-sm font-medium text-ink-500">
          Current balance
        </h2>
        <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums text-ink-900" data-testid="account-balance">
          {formatVnd(b.balance)}
        </p>
        <dl className="mt-4 space-y-2 border-t border-ink-100 pt-4 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3">
              <dt className="text-ink-500">{k}</dt>
              <dd className="tabular-nums text-ink-900">{v}</dd>
            </div>
          ))}
        </dl>
        {drafts > 0 && <p className="mt-3 text-xs text-ink-500">{drafts} receipt {drafts === 1 ? "draft" : "drafts"} in this account {drafts === 1 ? "isn't" : "aren't"} counted until confirmed.</p>}
      </section>

      <section className={`${card} p-5 sm:p-6`} aria-labelledby="act-heading">
        <div className="flex items-center justify-between gap-3">
          <h2 id="act-heading" className="text-[15px] font-semibold text-ink-900">
            Recent activity
          </h2>
          <Link href={`/transactions?account=${encodeURIComponent(account.id)}`} className="text-xs font-medium text-accent-600 hover:underline">
            View all transactions
          </Link>
        </div>
        {activity.length === 0 ? (
          <p className="mt-3 text-sm text-ink-500">Nothing recorded in this account yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-ink-100">
            {activity.map((a) => (
              <li key={a.key} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink-900">{a.title}</p>
                  <p className="truncate text-xs text-ink-500">
                    {formatDate(a.date)} · {a.sub}
                  </p>
                </div>
                <p className={`shrink-0 text-sm font-semibold tabular-nums ${a.kind === "transfer" ? "text-ink-700" : a.amount < 0 ? "text-red-600" : "text-accent-700"}`}>{formatSignedVnd(a.amount)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={`${card} p-5 sm:p-6`} aria-labelledby="del-heading">
        <h2 id="del-heading" className="text-[15px] font-semibold text-ink-900">
          Delete account
        </h2>
        <p className="mt-1 text-sm text-ink-500">You can only delete an account that has no transactions or transfers, so no history is lost.</p>
        <button
          type="button"
          onClick={() => setConfirmDelete(true)}
          className="mt-3 inline-flex h-10 items-center rounded-xl border border-red-200 bg-white px-4 text-sm font-semibold text-red-600 transition hover:bg-red-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-100"
        >
          Delete account
        </button>
      </section>

      {dialog === "edit" && <AccountDialog editing={account} onClose={() => setDialog(null)} onToast={showToast} />}
      {dialog === "transfer" && <TransferDialog fromId={account.id} onClose={() => setDialog(null)} onToast={showToast} />}
      {confirmDelete && (
        <ConfirmDialog
          title={`Delete ${account.name}?`}
          body="The account will be removed. This can't be undone."
          confirmLabel="Delete account"
          busy={deleting}
          onConfirm={() => void onDelete()}
          onCancel={() => !deleting && setConfirmDelete(false)}
        />
      )}
    </div>
  );
}
