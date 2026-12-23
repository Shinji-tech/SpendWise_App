"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Alert from "@/components/Alert";
import { useShell } from "@/components/AppShell";
import ConfirmDialog from "@/components/ConfirmDialog";
import MoneyInput from "@/components/MoneyInput";
import { ChevronLeftIcon, FileIcon, ReceiptIcon, TrashIcon } from "@/components/app-icons";
import ReceiptPaper from "@/components/receipts/ReceiptPaper";
import ZoomModal from "@/components/receipts/ZoomModal";
import { api, ApiClientError } from "@/lib/api";
import {
  type AccountId,
  type ReviewField,
  type Transaction,
  type TransactionCategory,
} from "@/lib/data";
import { formatBytes, formatVnd, toISODate } from "@/lib/format";
import { useAccounts } from "@/lib/accounts-store";
import { useCategories } from "@/lib/categories-store";
import { useTransactions } from "@/lib/store";

type Row = { name: string; quantity: number | null; unitPrice: number | null; total: number | null };
type Errors = Partial<Record<"merchant" | "date" | "total" | "category" | "account" | "items", string>>;

const card = "rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const inputBase =
  "h-10 w-full rounded-xl border px-3 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100";
const primaryBtn =
  "inline-flex h-10 items-center justify-center rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500";
const outlineBtn =
  "inline-flex h-10 items-center justify-center rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60";

const tone = (warn: boolean, invalid: boolean) =>
  invalid ? "border-red-400 bg-red-50/40" : warn ? "border-amber-400 bg-amber-50" : "border-ink-200 bg-white";

function Field({ label, htmlFor, hint, warn, error, children }: { label: string; htmlFor: string; hint?: string | null; warn?: boolean; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-[13px] font-medium text-ink-700">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className="mt-1.5 text-xs text-red-600">
          {error}
        </p>
      ) : (
        hint && <p className={`mt-1.5 text-xs ${warn ? "font-medium text-amber-700" : "text-ink-500"}`}>{hint}</p>
      )}
    </div>
  );
}

export default function ReceiptReviewPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { updateTransaction, deleteTransaction } = useTransactions();
  const { accounts } = useAccounts();
  const { expense: expenseCategories } = useCategories();
  const { showToast } = useShell();

  const [tx, setTx] = useState<Transaction | null>(null);
  const [missing, setMissing] = useState(false);

  // form
  const [merchant, setMerchant] = useState("");
  const [date, setDate] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [tax, setTax] = useState<number | null>(null);
  const [discount, setDiscount] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [category, setCategory] = useState<TransactionCategory | "">("");
  const [account, setAccount] = useState<AccountId | "">("");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState<Set<string>>(new Set());
  // Keep the receipt breakdown open so the user can review and correct it before tax/discount.
  const [editItems, setEditItems] = useState(true);

  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ transaction: Transaction }>(`/api/transactions/${id}`)
      .then(({ transaction: t }) => {
        if (cancelled) return;
        if (t.status === "confirmed") return router.replace(`/transactions/${id}`); // already posted: nothing to review
        setTx(t);
        setMerchant(t.title);
        setDate(t.date);
        setRows((t.details?.items ?? []).map((i) => ({ name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, total: i.total })));
        setTax(t.details?.tax ?? null);
        setDiscount(t.details?.discount ?? null);
        setTotal(t.amount);
        setCategory(t.category);
        setAccount(t.account);
        setNote(t.note);
      })
      .catch((err) => !cancelled && (err instanceof ApiClientError && err.status === 404 ? setMissing(true) : setFormError("Couldn't load this receipt. Please try again.")));
    return () => {
      cancelled = true;
    };
  }, [id, router]);

  const flags = tx?.reviewFlags ?? [];
  const touch = (k: string) => setTouched((s) => (s.has(k) ? s : new Set(s).add(k)));
  const flagFor = (f: ReviewField) => (touched.has(f) ? undefined : flags.find((x) => x.field === f));

  // What the line items add up to. Tax is already included in Vietnamese receipt prices, so it is not added again.
  const { computed, itemsSum } = useMemo(() => {
    const sum = rows.reduce((a, r) => a + (r.total ?? 0), 0);
    return { itemsSum: sum, computed: sum - (discount ?? 0) };
  }, [rows, discount]);
  const hasItems = rows.length > 0;
  const mismatch = hasItems && total !== computed;
  const difference = total !== null ? Math.abs(total - computed) : null;
  const generalFlags = flags.filter((f) => f.field === "general");

  if (missing) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <h1 className="text-lg font-semibold text-ink-900">Receipt not found</h1>
        <p className="mt-1 text-sm text-ink-500">It may have been confirmed or discarded already.</p>
        <Link href="/transactions" className={`${primaryBtn} mt-4`}>
          Back to transactions
        </Link>
      </div>
    );
  }
  if (!tx) {
    return (
      <div className="py-16 text-center text-sm text-ink-500" aria-busy="true">
        {formError ?? "Loading your receipt…"}
      </div>
    );
  }
  const draft = tx;

  const setRow = (i: number, patch: Partial<Row>) => {
    touch("items");
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  const recalc = (r: Row): Row => (r.quantity && r.unitPrice !== null ? { ...r, total: Math.round(r.quantity * r.unitPrice) } : r);

  function validate(): Errors {
    const e: Errors = {};
    if (merchant.trim().length < 2) e.merchant = "Enter the merchant name.";
    if (!date) e.date = "Pick a date.";
    else if (date > toISODate(new Date())) e.date = "The date can't be in the future.";
    if (!total || total <= 0) e.total = "Enter a total greater than 0.";
    if (!category) e.category = "Choose a category.";
    if (!account) e.account = "Choose an account.";
    if (rows.some((r) => !r.name.trim() || !r.quantity || r.quantity <= 0 || r.total === null)) {
      e.items = "Every line item needs a name, a quantity above 0 and a total.";
      setEditItems(true);
    }
    return e;
  }

  async function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    if (saving || mismatch) return;
    const e = validate();
    setErrors(e);
    setFormError(null);
    const first = (["merchant", "date", "total", "items", "category", "account"] as const).find((k) => e[k]);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(`[data-field="${first}"]`)?.focus();
      return;
    }
    setSaving(true);
    try {
      await updateTransaction(draft.id, {
        type: "expense",
        title: merchant.trim(),
        note: note.trim(),
        amount: total as number,
        date,
        category: category as TransactionCategory,
        account: account as AccountId,
        status: "confirmed",
        details: {
          address: draft.details?.address ?? null,
          time: draft.details?.time ?? null,
          number: draft.details?.number ?? null,
          subtotal: hasItems ? itemsSum : draft.details?.subtotal ?? null,
          tax,
          discount,
          items: rows.map((r) => ({ name: r.name.trim(), quantity: r.quantity as number, unitPrice: r.unitPrice, total: r.total as number })),
        },
      });
      showToast("Receipt confirmed", `${formatVnd(total as number)} was added to your balance and budgets.`);
      router.push(`/transactions/${draft.id}`);
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) {
        const mapped: Errors = {};
        if (err.fields.title) mapped.merchant = err.fields.title;
        if (err.fields.date) mapped.date = err.fields.date;
        if (err.fields.amount) mapped.total = err.fields.amount;
        if (err.fields.category) mapped.category = err.fields.category;
        if (err.fields.account) mapped.account = err.fields.account;
        if (err.fields.details) mapped.items = err.fields.details;
        setErrors(mapped);
      }
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't save. Please try again.");
      setSaving(false);
    }
  }

  async function discard() {
    setDiscarding(true);
    try {
      await deleteTransaction(draft.id);
      showToast("Receipt discarded", "Nothing was added to your balance.");
      router.push("/scan-receipt");
    } catch (err) {
      setConfirmDiscard(false);
      setDiscarding(false);
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't discard. Please try again.");
    }
  }

  const receipt = draft.receipt;
  const paper = <ReceiptPaper merchant={merchant || draft.title} date={date || draft.date} account={(account || draft.account) as AccountId} total={hasItems ? computed : total ?? 0} details={{ address: draft.details?.address ?? null, time: draft.details?.time ?? null, number: draft.details?.number ?? null, subtotal: hasItems ? itemsSum : null, tax, discount, items: rows.filter((r) => r.name && r.quantity && r.total !== null).map((r) => ({ name: r.name, quantity: r.quantity as number, unitPrice: r.unitPrice, total: r.total as number })) }} />;
  const needsReview = mismatch || flags.length > 0;
  const mFlag = flagFor("merchant");
  const dFlag = flagFor("date");
  const tFlag = flagFor("total");
  const cFlag = flagFor("category");
  const aFlag = flagFor("account");
  const iFlag = flagFor("items");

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
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink-900">Receipt review</h1>
        <p className="mt-1 text-sm text-ink-500">Check the original. Correct the details. Save only when they match.</p>
      </div>

      {mismatch && (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <p className="font-semibold">Total doesn&apos;t match the sum of items.</p>
          <p className="mt-0.5">
            Extracted total: {total !== null ? formatVnd(total) : "none"} · Computed total: {formatVnd(computed)}
            {difference !== null ? ` · Difference: ${formatVnd(difference)}` : ""}
          </p>
        </div>
      )}
      <Alert tone="info">
        <p className="font-semibold">Draft not posted</p>
        <p>This receipt is excluded from your balances, budgets and analytics.</p>
      </Alert>
      {generalFlags.length > 0 && (
        <Alert tone="info">
          <ul className="list-disc space-y-0.5 pl-4">
            {generalFlags.map((f) => (
              <li key={f.message}>{f.message}</li>
            ))}
          </ul>
        </Alert>
      )}
      {formError && <Alert tone="error">{formError}</Alert>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        {/* Original */}
        <section className={`${card} p-5 lg:sticky lg:top-0 lg:self-start`} aria-labelledby="orig-heading">
          <h2 id="orig-heading" className="text-[15px] font-semibold text-ink-900">
            Original receipt
          </h2>
          {receipt && (
            <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-500">
              <ReceiptIcon className="h-4 w-4 shrink-0" />
              <span className="truncate">{receipt.name}</span>
              <span className="shrink-0">· 1 {receipt.kind === "pdf" ? "PDF" : "image"}{receipt.size > 0 ? ` · ${formatBytes(receipt.size)}` : ""}</span>
            </p>
          )}
          <div className="mt-4 rounded-xl bg-ink-100/70 p-4">
            {receipt?.url && receipt.kind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={receipt.url} alt={`Receipt ${receipt.name}`} className="mx-auto max-h-[520px] w-auto rounded-md border border-ink-200 bg-white object-contain" />
            ) : receipt?.url && receipt.kind === "pdf" ? (
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                <FileIcon className="h-10 w-10 text-ink-400" />
                <a href={receipt.url} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-accent-600 hover:underline">
                  Open PDF in a new tab
                </a>
              </div>
            ) : (
              <>
                {paper}
                <p className="mt-3 text-center text-[11px] text-ink-500">The original image isn&apos;t stored for this record. This is rebuilt from the details read from it.</p>
              </>
            )}
          </div>
          <button type="button" onClick={() => setZoom(true)} className={`${outlineBtn} mt-4 w-full`}>
            Zoom receipt
          </button>
        </section>

        {/* Extracted fields */}
        <form ref={formRef} noValidate onSubmit={onSubmit} className={`${card} p-5`} aria-labelledby="fields-heading">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="fields-heading" className="text-[15px] font-semibold text-ink-900">
                Extracted fields
              </h2>
              <p className="mt-0.5 text-xs text-ink-500">{needsReview ? "Review the amber fields before saving." : "Everything looks consistent. Check it against the original."}</p>
            </div>
            {needsReview && <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Needs review</span>}
          </div>

          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Merchant" htmlFor="rv-merchant" warn hint={mFlag?.message} error={errors.merchant}>
                <input
                  id="rv-merchant"
                  data-field="merchant"
                  value={merchant}
                  maxLength={60}
                  onChange={(e) => {
                    setMerchant(e.target.value);
                    touch("merchant");
                    setErrors((x) => ({ ...x, merchant: undefined }));
                  }}
                  className={`${inputBase} ${tone(!!mFlag, !!errors.merchant)}`}
                />
              </Field>
              <Field label="Date" htmlFor="rv-date" hint={dFlag?.message} warn error={errors.date}>
                <input
                  id="rv-date"
                  data-field="date"
                  type="date"
                  value={date}
                  max={toISODate(new Date())}
                  onChange={(e) => {
                    setDate(e.target.value);
                    touch("date");
                    setErrors((x) => ({ ...x, date: undefined }));
                  }}
                  className={`${inputBase} ${tone(!!dFlag, !!errors.date)}`}
                />
              </Field>
            </div>

            {/* Line items */}
            <div data-field="items" tabIndex={-1} className="outline-none">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[13px] font-medium text-ink-700">Line items</h3>
                <button type="button" onClick={() => setEditItems((v) => !v)} className="text-xs font-semibold text-accent-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400">
                  {editItems ? "Done editing" : "Add or edit line items"}
                </button>
              </div>
              {rows.length === 0 && (
                <p className="mt-2 text-sm text-ink-500">
                  No line items were read from the receipt. Add them here to keep a detailed breakdown, or leave this blank to save with just the total.
                </p>
              )}
              {rows.length > 0 && (
                <div className={`mt-2 overflow-x-auto rounded-xl border ${iFlag ? "border-amber-300 bg-amber-50/40" : "border-ink-200"}`}>
                  <table className="w-full min-w-[420px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-ink-100 text-xs text-ink-500">
                        <th className="px-3 py-2 font-medium">Name</th>
                        <th className="w-16 px-2 py-2 text-right font-medium">Qty</th>
                        <th className="w-28 px-2 py-2 text-right font-medium">Unit price</th>
                        <th className="w-28 px-3 py-2 text-right font-medium">Total</th>
                        {editItems && <th className="w-8" />}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ink-100">
                      {rows.map((r, i) =>
                        editItems ? (
                          <tr key={i}>
                            <td className="px-3 py-1.5">
                              <input aria-label={`Item ${i + 1} name`} value={r.name} maxLength={100} onChange={(e) => setRow(i, { name: e.target.value })} className={`${inputBase} h-9 border-ink-200`} />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                aria-label={`Item ${i + 1} quantity`}
                                type="number"
                                min="0"
                                step="any"
                                value={r.quantity ?? ""}
                                onChange={(e) => setRow(i, recalc({ ...r, quantity: e.target.value === "" ? null : Number(e.target.value) }))}
                                className={`${inputBase} h-9 border-ink-200 px-2 text-right`}
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <MoneyInput aria-label={`Item ${i + 1} unit price`} value={r.unitPrice} onChange={(v) => setRow(i, recalc({ ...r, unitPrice: v }))} className="h-9" />
                            </td>
                            <td className="px-3 py-1.5">
                              <MoneyInput aria-label={`Item ${i + 1} total`} value={r.total} onChange={(v) => setRow(i, { total: v })} className="h-9" />
                            </td>
                            <td className="pr-2">
                              <button
                                type="button"
                                aria-label={`Remove item ${i + 1}`}
                                onClick={() => {
                                  touch("items");
                                  setRows((rs) => rs.filter((_, j) => j !== i));
                                }}
                                className="rounded-lg p-1.5 text-ink-400 hover:bg-red-50 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300"
                              >
                                <TrashIcon className="h-4 w-4" />
                              </button>
                            </td>
                          </tr>
                        ) : (
                          <tr key={i}>
                            <td className="px-3 py-2 text-ink-900">{r.name}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-ink-700">{r.quantity}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-ink-700">{r.unitPrice !== null ? formatVnd(r.unitPrice) : "—"}</td>
                            <td className="px-3 py-2 text-right font-medium tabular-nums text-ink-900">{r.total !== null ? formatVnd(r.total) : "—"}</td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              )}
              {editItems && (
                <button
                  type="button"
                  onClick={() => {
                    touch("items");
                    setRows((rs) => [...rs, { name: "", quantity: 1, unitPrice: null, total: null }]);
                  }}
                  className={`${outlineBtn} mt-2 h-9`}
                >
                  Add a line
                </button>
              )}
              {errors.items ? (
                <p role="alert" className="mt-1.5 text-xs text-red-600">
                  {errors.items}
                </p>
              ) : (
                iFlag && <p className="mt-1.5 text-xs font-medium text-amber-700">{iFlag.message}</p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Tax (included in prices)" htmlFor="rv-tax">
                <MoneyInput id="rv-tax" value={tax} onChange={setTax} placeholder="0" />
              </Field>
              <Field label="Discount" htmlFor="rv-discount">
                <MoneyInput id="rv-discount" value={discount} onChange={(v) => { setDiscount(v); touch("total"); }} placeholder="0" />
              </Field>
            </div>

            {/* Total */}
            <div className={`rounded-xl border p-3.5 ${mismatch || tFlag ? "border-amber-300 bg-amber-50/60" : "border-ink-200 bg-ink-100/40"}`}>
              <Field
                label="Extracted total"
                htmlFor="rv-total"
                warn
                hint={mismatch ? "Low confidence · check against the receipt" : tFlag?.message}
                error={errors.total}
              >
                <MoneyInput
                  id="rv-total"
                  data-field="total"
                  value={total}
                  warn={mismatch || !!tFlag}
                  invalid={!!errors.total}
                  onChange={(v) => {
                    setTotal(v);
                    touch("total");
                    setErrors((x) => ({ ...x, total: undefined }));
                  }}
                  className="text-base font-semibold"
                />
              </Field>
              {hasItems && (
                <div className="mt-3 border-t border-amber-200/60 pt-3 text-xs text-ink-700">
                  <p>
                    Computed total: <span className="font-semibold tabular-nums">{formatVnd(computed)}</span>
                  </p>
                  <p className="mt-0.5 text-ink-500">
                    {rows.map((r) => formatVnd(r.total ?? 0)).join(" + ")}
                    {discount ? ` − ${formatVnd(discount)} discount` : " − 0đ discount"} (tax is already included in prices)
                  </p>
                  {mismatch && computed > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setTotal(computed);
                        touch("total");
                        setErrors((x) => ({ ...x, total: undefined }));
                      }}
                      className={`${outlineBtn} mt-3 w-full`}
                    >
                      Use computed total
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Suggested category" htmlFor="rv-category" warn hint={cFlag?.message} error={errors.category}>
                <select
                  id="rv-category"
                  data-field="category"
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value as TransactionCategory);
                    touch("category");
                    setErrors((x) => ({ ...x, category: undefined }));
                  }}
                  className={`${inputBase} ${tone(!!cFlag, !!errors.category)}`}
                >
                  <option value="" disabled>
                    Select category
                  </option>
                  {expenseCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Account" htmlFor="rv-account" warn hint={aFlag?.message} error={errors.account}>
                <select
                  id="rv-account"
                  data-field="account"
                  value={account}
                  onChange={(e) => {
                    setAccount(e.target.value as AccountId);
                    touch("account");
                    setErrors((x) => ({ ...x, account: undefined }));
                  }}
                  className={`${inputBase} ${tone(!!aFlag, !!errors.account)}`}
                >
                  <option value="" disabled>
                    Select account
                  </option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <Field label="Note" htmlFor="rv-note">
              <textarea
                id="rv-note"
                rows={2}
                maxLength={120}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Add a personal note (optional)"
                className={`${inputBase} h-auto resize-none border-ink-200 bg-white py-2.5`}
              />
            </Field>
          </div>

          <div className="mt-6 space-y-3">
            {mismatch && <p className="text-xs text-amber-700">Correct the extracted total to enable saving.</p>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button type="submit" disabled={mismatch || saving} className={primaryBtn}>
                {saving ? "Saving…" : "Confirm and save"}
              </button>
              <button type="button" onClick={() => setConfirmDiscard(true)} disabled={saving} className={outlineBtn}>
                Discard
              </button>
            </div>
          </div>
        </form>
      </div>

      {zoom && (
        <ZoomModal title={receipt?.name ?? "Receipt"} onClose={() => setZoom(false)}>
          {receipt?.url && receipt.kind === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={receipt.url} alt={`Receipt ${receipt.name}`} className="max-h-[80vh] w-auto rounded-md bg-white object-contain" />
          ) : (
            <div className="w-[320px]">{paper}</div>
          )}
        </ZoomModal>
      )}

      {confirmDiscard && (
        <ConfirmDialog
          title="Discard this receipt?"
          body="The draft and its photo will be deleted. Nothing has been added to your balance."
          confirmLabel="Discard receipt"
          busyLabel="Discarding…"
          busy={discarding}
          onConfirm={() => void discard()}
          onCancel={() => setConfirmDiscard(false)}
        />
      )}
    </div>
  );
}
