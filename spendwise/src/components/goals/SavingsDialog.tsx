"use client";

import { useId, useState, type FormEvent } from "react";
import Alert from "@/components/Alert";
import Modal from "@/components/Modal";
import MoneyInput from "@/components/MoneyInput";
import { ApiClientError } from "@/lib/api";
import { formatVnd, toISODate } from "@/lib/format";
import { useGoals } from "@/lib/goals-store";
import type { GoalProgress } from "@/lib/goals";

type Props = {
  goal: GoalProgress;
  onClose: () => void;
  onToast: (title: string, description?: string, tone?: "success" | "error") => void;
};

const field =
  "h-11 w-full rounded-xl border bg-white px-3.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100";
const label = "mb-1.5 block text-[13px] font-medium text-ink-700";

/** Add savings to a goal. This earmarks money you already have; it does not create a transaction. */
export default function SavingsDialog({ goal, onClose, onToast }: Props) {
  const { addSavings } = useGoals();
  const uid = useId();
  const today = toISODate(new Date());
  const [amount, setAmount] = useState<number | null>(null);
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; date?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: typeof errors = {};
    if (!amount || amount <= 0) next.amount = "Enter an amount greater than 0.";
    else if (amount > goal.left) next.amount = `That's more than the ${formatVnd(goal.left)} left to save.`;
    if (!date) next.date = "Pick a date.";
    else if (date > today) next.date = "The date can't be in the future.";
    setErrors(next);
    setFormError(null);
    if (next.amount || next.date) return;
    setSaving(true);
    try {
      const g = await addSavings(goal.id, { amount: amount as number, date, note: note.trim() });
      const done = g.saved >= g.target;
      onToast(done ? "Goal reached" : "Savings added", done ? `You've saved the full ${formatVnd(g.target)} for ${g.name}.` : `${formatVnd(amount as number)} added to ${g.name}.`);
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) setErrors({ amount: err.fields.amount, date: err.fields.date });
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't add the savings. Please try again.");
      setSaving(false);
    }
  }

  return (
    <Modal title={`Add savings`} description={`${goal.name} · ${formatVnd(goal.left)} left to save`} onClose={onClose} onSubmit={onSubmit} busy={saving}>
      <div className="mt-5 space-y-4">
        {formError && <Alert tone="error">{formError}</Alert>}
        <Alert tone="info">This earmarks money you already have. It doesn&apos;t change your account balance.</Alert>
        <div>
          <label htmlFor={`${uid}-amount`} className={label}>
            Amount
          </label>
          <MoneyInput
            id={`${uid}-amount`}
            value={amount}
            invalid={!!errors.amount}
            placeholder="0"
            className="h-11 text-base"
            onChange={(v) => {
              setAmount(v);
              setErrors((x) => ({ ...x, amount: undefined }));
            }}
          />
          {errors.amount && (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.amount}
            </p>
          )}
          {goal.suggested > 0 && (
            <button
              type="button"
              onClick={() => {
                setAmount(goal.suggested);
                setErrors((x) => ({ ...x, amount: undefined }));
              }}
              className="mt-1.5 block text-xs font-semibold text-accent-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400"
            >
              Use suggested {formatVnd(goal.suggested)}
            </button>
          )}
        </div>
        <div>
          <label htmlFor={`${uid}-date`} className={label}>
            Date
          </label>
          <input
            id={`${uid}-date`}
            type="date"
            value={date}
            max={today}
            onChange={(e) => {
              setDate(e.target.value);
              setErrors((x) => ({ ...x, date: undefined }));
            }}
            className={`${field} ${errors.date ? "border-red-400" : "border-ink-200"}`}
          />
          {errors.date && (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.date}
            </p>
          )}
        </div>
        <div>
          <label htmlFor={`${uid}-note`} className={label}>
            Note
          </label>
          <input id={`${uid}-note`} value={note} maxLength={120} placeholder="Optional" onChange={(e) => setNote(e.target.value)} className={`${field} border-ink-200`} />
        </div>
      </div>
      <div className="mt-6 grid grid-cols-1 gap-3">
        <button
          type="submit"
          disabled={saving}
          className="h-11 rounded-xl bg-accent-600 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500"
        >
          {saving ? "Saving…" : "Add savings"}
        </button>
        <button type="button" onClick={onClose} disabled={saving} className="h-11 rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60">
          Cancel
        </button>
      </div>
    </Modal>
  );
}
