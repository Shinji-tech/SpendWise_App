"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Alert from "@/components/Alert";
import { useShell } from "@/components/AppShell";
import ConfirmDialog from "@/components/ConfirmDialog";
import { ChevronLeftIcon, FileIcon, ReceiptIcon, TrashIcon } from "@/components/app-icons";
import { CategoryIcon } from "@/components/dashboard/categoryIcon";
import ReceiptPaper from "@/components/receipts/ReceiptPaper";
import { StatusPill } from "@/components/transactions/TransactionTable";
import { api, ApiClientError } from "@/lib/api";
import {
  CATEGORY_LABEL,
  EXPENSE_CATEGORIES,
  type ReceiptDetails,
  type Transaction,
  type TransactionCategory,
} from "@/lib/data";
import { formatBytes, formatDate, formatSignedVnd, formatVnd } from "@/lib/format";
import { useAccounts } from "@/lib/accounts-store";
import { useTransactions } from "@/lib/store";

const card = "rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";

export default function TransactionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { transactions, updateTransaction, deleteTransaction } = useTransactions();
  const { nameOf } = useAccounts();
  const { openEdit, showToast } = useShell();

  const base = transactions.find((t) => t.id === id);
  const [details, setDetails] = useState<ReceiptDetails | null | undefined>(undefined); // undefined = loading
  const [missing, setMissing] = useState(false);
  const [category, setCategory] = useState<TransactionCategory | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // The list is already loaded; only the receipt details (items, tax...) come from the server.
  const receiptUrl = base?.receipt?.url;
  useEffect(() => {
    let cancelled = false;
    api<{ transaction: Transaction }>(`/api/transactions/${id}`)
      .then(({ transaction }) => !cancelled && setDetails(transaction.details ?? null))
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 404) setMissing(true);
        else setDetails(null);
      });
    return () => {
      cancelled = true;
    };
  }, [id, receiptUrl]);

  useEffect(() => {
    if (base) setCategory(base.category);
  }, [base]);

  if (!base || missing) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <h1 className="text-lg font-semibold text-ink-900">Transaction not found</h1>
        <p className="mt-1 text-sm text-ink-500">It may have been deleted. Your other records are safe.</p>
        <Link
          href="/transactions"
          className="mt-4 inline-flex h-10 items-center rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
        >
          Back to transactions
        </Link>
      </div>
    );
  }

  const t = base;
  const income = t.type === "income";
  const draft = t.status !== "confirmed";
  const items = details?.items ?? [];
  const categoryChanged = category !== null && category !== t.category;

  async function saveCategory() {
    if (!categoryChanged || savingCategory || category === null) return;
    setSavingCategory(true);
    setCategoryError(null);
    try {
      await updateTransaction(t.id, { category });
      showToast("Category saved", `${t.title} is now in ${CATEGORY_LABEL[category]}. Your budgets are up to date.`);
    } catch (err) {
      setCategoryError(err instanceof ApiClientError ? err.message : "Couldn't save the category. Please try again.");
    } finally {
      setSavingCategory(false);
    }
  }

  async function remove() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteTransaction(t.id);
      showToast("Transaction deleted", "Your balance and budgets are up to date.");
      router.push("/transactions");
    } catch (err) {
      setConfirmDelete(false);
      setDeleting(false);
      setDeleteError(err instanceof ApiClientError ? err.message : "Couldn't delete. Please try again.");
    }
  }

  return (
    <div className="space-y-4 pb-6">
      <div>
        <Link
          href="/transactions"
          className="inline-flex items-center gap-1 rounded text-xs font-semibold text-accent-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400"
        >
          <ChevronLeftIcon className="h-3.5 w-3.5" />
          Transactions
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink-900">Transaction detail</h1>
        <p className="mt-1 text-sm text-ink-500">
          {t.title} · {formatDate(t.date)}
        </p>
      </div>

      {draft && (
        <Alert tone="info">
          This is a receipt draft. It is not included in your balances, budgets or analytics until it is confirmed.
        </Alert>
      )}
      {deleteError && <Alert tone="error">{deleteError}</Alert>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        {/* Receipt */}
        <section className={`${card} p-5`} aria-labelledby="receipt-heading">
          <h2 id="receipt-heading" className="text-[15px] font-semibold text-ink-900">
            Attached receipt
          </h2>
          {t.receipt ? (
            <>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-500">
                <ReceiptIcon className="h-4 w-4 shrink-0" />
                <span className="truncate">{t.receipt.name}</span>
                {t.receipt.size > 0 && <span className="shrink-0">· {formatBytes(t.receipt.size)}</span>}
              </p>

              <div className="mt-4 rounded-xl bg-ink-100/70 p-4">
                {t.receipt.url && t.receipt.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={t.receipt.url} alt={`Receipt ${t.receipt.name}`} className="mx-auto max-h-[520px] w-auto rounded-md border border-ink-200 bg-white object-contain" />
                ) : t.receipt.url && t.receipt.kind === "pdf" ? (
                  <div className="flex flex-col items-center gap-2 py-8 text-center">
                    <FileIcon className="h-10 w-10 text-ink-400" />
                    <p className="text-sm text-ink-700">PDF receipt</p>
                    <a
                      href={t.receipt.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm font-semibold text-accent-600 hover:underline"
                    >
                      Open PDF in a new tab
                    </a>
                  </div>
                ) : (
                  <>
                    <ReceiptPaper merchant={t.title} date={t.date} account={t.account} total={t.amount} details={details ?? undefined} />
                    <p className="mt-3 text-center text-[11px] text-ink-500">
                      The original image isn&apos;t stored for this record. This is rebuilt from the details read from it.
                    </p>
                  </>
                )}
              </div>

              {t.receipt.url ? (
                <a
                  href={`${t.receipt.url}?download=1`}
                  className="mt-4 inline-flex h-10 w-full items-center justify-center rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
                >
                  Download receipt
                </a>
              ) : (
                <button
                  type="button"
                  disabled
                  title="No original file is stored for this record"
                  className="mt-4 h-10 w-full cursor-not-allowed rounded-xl border border-ink-200 bg-ink-100 text-sm font-semibold text-ink-400"
                >
                  Download receipt
                </button>
              )}
            </>
          ) : (
            <div className="mt-4 rounded-xl border border-dashed border-ink-200 px-4 py-10 text-center">
              <p className="text-sm font-semibold text-ink-900">No receipt attached</p>
              <p className="mt-1 text-xs text-ink-500">Use Edit transaction to attach a photo or PDF.</p>
            </div>
          )}
        </section>

        {/* Details */}
        <section className={`${card} p-5`} aria-labelledby="detail-heading">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-50 text-accent-600">
                <CategoryIcon category={t.category} className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h2 id="detail-heading" className="truncate text-lg font-semibold text-ink-900">
                  {t.title}
                </h2>
                <p className="text-xs text-ink-500">
                  {income ? "Income" : "Expense"} · {formatDate(t.date)}
                  {details?.time ? ` · ${details.time}` : ""} · {nameOf(t.account)}
                </p>
              </div>
            </div>
            <div className="shrink-0 text-right">
              <p className={`text-xl font-semibold tabular-nums ${income ? "text-emerald-600" : "text-red-600"}`}>
                {formatSignedVnd(income ? t.amount : -t.amount)}
              </p>
              <div className="mt-1">
                <StatusPill status={t.status} />
              </div>
            </div>
          </div>

          {(details?.address || details?.number) && (
            <p className="mt-3 text-xs text-ink-500">
              {[details?.address, details?.number ? `Receipt no. ${details.number}` : null].filter(Boolean).join(" · ")}
            </p>
          )}

          {/* Category */}
          <div className="mt-5 border-t border-ink-100 pt-4">
            <label htmlFor="detail-category" className="text-xs font-medium text-ink-500">
              Category
            </label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <select
                id="detail-category"
                value={category ?? t.category}
                disabled={income || savingCategory}
                onChange={(e) => setCategory(e.target.value as TransactionCategory)}
                className="h-10 min-w-[190px] flex-1 rounded-xl border border-ink-200 bg-white px-3 text-sm text-ink-900 focus:border-accent-500 focus:outline-none focus:ring-4 focus:ring-accent-100 disabled:bg-ink-100 disabled:text-ink-500"
              >
                {income ? (
                  <option value="income">{CATEGORY_LABEL.income}</option>
                ) : (
                  EXPENSE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABEL[c]}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                onClick={() => void saveCategory()}
                disabled={!categoryChanged || savingCategory}
                className="h-10 rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:bg-ink-200 disabled:text-ink-500"
              >
                {savingCategory ? "Saving…" : "Save category"}
              </button>
            </div>
            {categoryError && (
              <p role="alert" className="mt-1.5 text-xs text-red-600">
                {categoryError}
              </p>
            )}
          </div>

          {/* Line items */}
          <div className="mt-5 border-t border-ink-100 pt-4">
            <h3 className="text-sm font-semibold text-ink-900">Line items</h3>
            {details === undefined ? (
              <div className="mt-3 space-y-2" aria-busy="true" aria-label="Loading line items">
                <div className="h-4 w-3/4 animate-pulse rounded bg-ink-100" />
                <div className="h-4 w-2/3 animate-pulse rounded bg-ink-100" />
              </div>
            ) : items.length === 0 ? (
              <p className="mt-2 text-sm text-ink-500">No line items were recorded for this transaction.</p>
            ) : (
              <table className="mt-2 w-full text-left text-sm">
                <thead>
                  <tr className="text-xs text-ink-500">
                    <th className="py-1.5 pr-2 font-medium">Name</th>
                    <th className="px-2 py-1.5 text-right font-medium">Qty</th>
                    <th className="px-2 py-1.5 text-right font-medium">Unit price</th>
                    <th className="py-1.5 pl-2 text-right font-medium">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {items.map((it, i) => (
                    <tr key={i}>
                      <td className="py-2 pr-2 text-ink-900">{it.name}</td>
                      <td className="px-2 py-2 text-right tabular-nums text-ink-700">{it.quantity}</td>
                      <td className="px-2 py-2 text-right tabular-nums text-ink-700">{it.unitPrice !== null ? formatVnd(it.unitPrice) : "—"}</td>
                      <td className="py-2 pl-2 text-right tabular-nums font-medium text-ink-900">{formatVnd(it.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <dl className="mt-3 space-y-1 border-t border-ink-100 pt-3 text-sm">
              {details?.tax != null && (
                <div className="flex justify-between">
                  <dt className="text-ink-500">Tax (included)</dt>
                  <dd className="tabular-nums text-ink-700">{formatVnd(details.tax)}</dd>
                </div>
              )}
              {details?.discount != null && (
                <div className="flex justify-between">
                  <dt className="text-ink-500">Discount</dt>
                  <dd className="tabular-nums text-ink-700">{formatVnd(details.discount)}</dd>
                </div>
              )}
              <div className="flex justify-between text-base font-semibold">
                <dt className="text-ink-900">Total</dt>
                <dd className="tabular-nums text-ink-900">{formatVnd(t.amount)}</dd>
              </div>
            </dl>
          </div>

          {/* Note */}
          <div className="mt-5 border-t border-ink-100 pt-4">
            <p className="text-xs font-medium text-ink-500">Note</p>
            <p className="mt-1 text-sm text-ink-900">{t.note || "No note"}</p>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => openEdit(t.id)}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-accent-600 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
            >
              Edit transaction
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-white text-sm font-semibold text-red-600 transition hover:bg-red-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-100"
            >
              <TrashIcon className="h-4 w-4" />
              Delete transaction
            </button>
          </div>
        </section>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          title="Delete this transaction?"
          body="This removes the record and updates your balance. It can't be undone."
          confirmLabel="Delete transaction"
          busy={deleting}
          onConfirm={() => void remove()}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}
