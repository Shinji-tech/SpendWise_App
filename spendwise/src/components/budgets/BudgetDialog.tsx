"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Alert from "@/components/Alert";
import ConfirmDialog from "@/components/ConfirmDialog";
import MoneyInput from "@/components/MoneyInput";
import { ChevronDownIcon, CloseIcon } from "@/components/app-icons";
import { ApiClientError } from "@/lib/api";
import { useBudgets } from "@/lib/budgets-store";
import { useCategories } from "@/lib/categories-store";
import type { CategoryId } from "@/lib/data";
import type { BudgetStatus } from "@/lib/finance";
import { formatVnd } from "@/lib/format";

type Props = {
  /** Present when editing. */
  editing?: BudgetStatus;
  /** What has been spent this month per category, to give context while choosing a limit. */
  spentByCategory: Record<string, number>;
  monthLabel: string;
  onClose: () => void;
  onToast: (title: string, description?: string, tone?: "success" | "error") => void;
};

const selectCls =
  "h-11 w-full appearance-none rounded-xl border bg-white px-3.5 pr-10 text-sm text-ink-900 outline-none transition hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100 disabled:bg-ink-100 disabled:text-ink-500";

/** Create budget / Edit budget. One limit per category, per month. */
export default function BudgetDialog({ editing, spentByCategory, monthLabel, onClose, onToast }: Props) {
  const { budgets, createBudget, updateBudget, deleteBudget } = useBudgets();
  const { expense, nameOf } = useCategories();
  const uid = useId();
  const taken = new Set(budgets.map((b) => b.category));
  const available = expense.map((c) => c.id).filter((c) => !taken.has(c));

  const [category, setCategory] = useState<CategoryId | "">(editing?.category ?? (available.length === 1 ? available[0] : ""));
  const [limit, setLimit] = useState<number | null>(editing?.limit ?? null);
  const [errors, setErrors] = useState<{ category?: string; limit?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const firstRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLFormElement>(null);

  // Keep the latest callbacks/flags in refs so the effect below runs once (on open) and never steals focus again.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const confirmRef = useRef(false);
  confirmRef.current = confirmDelete;
  // Whatever had focus when the dialog opened (the button that opened it), captured during the first render.
  const openerRef = useRef<HTMLElement | null | undefined>(undefined);
  if (openerRef.current === undefined) openerRef.current = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);

  // Focus the first field on open and give focus back on close; Escape closes; Tab stays inside the dialog.
  useEffect(() => {
    const prev = openerRef.current;
    (editing ? panelRef.current?.querySelector<HTMLElement>("input") : firstRef.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (confirmRef.current) return; // the delete confirmation handles its own keys
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === "Tab" && panelRef.current) {
        const els = [...panelRef.current.querySelectorAll<HTMLElement>("button, input, select, [href]")].filter((el) => !el.hasAttribute("disabled"));
        if (!els.length) return;
        const first = els[0];
        const last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const spent = category ? spentByCategory[category] ?? 0 : null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: typeof errors = {};
    if (!category) next.category = "Choose a category.";
    if (!limit || limit <= 0) next.limit = "Enter a monthly limit greater than 0.";
    setErrors(next);
    setFormError(null);
    if (next.category || next.limit) return;
    setSaving(true);
    try {
      if (editing) {
        await updateBudget(editing.id, limit as number);
        onToast("Budget updated", `${nameOf(editing.category)} is now ${formatVnd(limit as number)} a month.`);
      } else {
        await createBudget(category as CategoryId, limit as number);
        onToast("Budget created", `${nameOf(category as CategoryId)} is limited to ${formatVnd(limit as number)} a month.`);
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) setErrors({ category: err.fields.category, limit: err.fields.limit });
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't save the budget. Please try again.");
      setSaving(false);
    }
  }

  async function onDelete() {
    if (!editing) return;
    setDeleting(true);
    try {
      await deleteBudget(editing.id);
      onToast("Budget deleted", `${nameOf(editing.category)} no longer has a monthly limit. Your transactions are untouched.`);
      onClose();
    } catch (err) {
      setConfirmDelete(false);
      setDeleting(false);
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't delete the budget. Please try again.");
    }
  }

  const title = editing ? "Edit budget" : "Create budget";
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center">
      <div className="absolute inset-0 bg-ink-900/40" onClick={() => !saving && onClose()} aria-hidden="true" />
      <form
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-title`}
        noValidate
        onSubmit={onSubmit}
        className="relative w-full max-w-md rounded-t-2xl bg-white p-6 shadow-xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id={`${uid}-title`} className="text-lg font-semibold text-ink-900">
              {title}
            </h2>
            <p className="mt-0.5 text-sm text-ink-500">A monthly limit for one category. It starts fresh each month.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400">
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          {formError && <Alert tone="error">{formError}</Alert>}
          <div>
            <label htmlFor={`${uid}-cat`} className="mb-1.5 block text-[13px] font-medium text-ink-700">
              Category
            </label>
            <div className="relative">
              <select
                id={`${uid}-cat`}
                ref={(el) => {
                  if (!editing) firstRef.current = el;
                }}
                value={category}
                disabled={!!editing}
                aria-invalid={!!errors.category || undefined}
                onChange={(e) => {
                  setCategory(e.target.value as CategoryId);
                  setErrors((x) => ({ ...x, category: undefined }));
                }}
                className={`${selectCls} ${errors.category ? "border-red-400" : "border-ink-200"}`}
              >
                <option value="" disabled>
                  Select category
                </option>
                {(editing ? [editing.category] : available).map((c) => (
                  <option key={c} value={c}>
                    {nameOf(c)}
                  </option>
                ))}
              </select>
              <ChevronDownIcon className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" />
            </div>
            {errors.category && (
              <p role="alert" className="mt-1.5 text-xs text-red-600">
                {errors.category}
              </p>
            )}
            {!editing && available.length === 0 && <p className="mt-1.5 text-xs text-ink-500">Every category already has a budget.</p>}
          </div>

          <div>
            <label htmlFor={`${uid}-limit`} className="mb-1.5 block text-[13px] font-medium text-ink-700">
              Monthly limit
            </label>
            <MoneyInput
              id={`${uid}-limit`}
              value={limit}
              invalid={!!errors.limit}
              placeholder="0"
              className="h-11 text-base"
              onChange={(v) => {
                setLimit(v);
                setErrors((x) => ({ ...x, limit: undefined }));
              }}
            />
            {errors.limit ? (
              <p role="alert" className="mt-1.5 text-xs text-red-600">
                {errors.limit}
              </p>
            ) : (
              spent !== null && (
                <p className="mt-1.5 text-xs text-ink-500">
                  You&apos;ve spent {formatVnd(spent)} in {monthLabel}. Drafts aren&apos;t counted.
                </p>
              )
            )}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-3">
          <button
            type="submit"
            disabled={saving || (!editing && available.length === 0)}
            className="h-11 rounded-xl bg-accent-600 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500"
          >
            {saving ? "Saving…" : editing ? "Save changes" : "Create budget"}
          </button>
          <button type="button" onClick={onClose} disabled={saving} className="h-11 rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60">
            Cancel
          </button>
          {editing && (
            <button type="button" onClick={() => setConfirmDelete(true)} disabled={saving} className="h-9 rounded-xl text-sm font-semibold text-red-600 transition hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
              Delete budget
            </button>
          )}
        </div>
      </form>

      {confirmDelete && editing && (
        <ConfirmDialog
          title="Delete this budget?"
          body={`${nameOf(editing.category)} will no longer have a monthly limit. Your transactions are not affected.`}
          confirmLabel="Delete budget"
          busy={deleting}
          onConfirm={() => void onDelete()}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}
