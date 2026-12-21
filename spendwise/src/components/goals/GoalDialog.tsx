"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import Alert from "@/components/Alert";
import ConfirmDialog from "@/components/ConfirmDialog";
import Modal from "@/components/Modal";
import MoneyInput from "@/components/MoneyInput";
import { TrashIcon } from "@/components/app-icons";
import { ApiClientError } from "@/lib/api";
import type { Goal, GoalContribution } from "@/lib/data";
import { formatDate, formatVnd, toISODate } from "@/lib/format";
import { useGoals } from "@/lib/goals-store";

type Props = {
  editing?: Goal;
  onClose: () => void;
  onToast: (title: string, description?: string, tone?: "success" | "error") => void;
};

type Errors = { name?: string; target?: string; deadline?: string };

const field =
  "h-11 w-full rounded-xl border bg-white px-3.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100";
const label = "mb-1.5 block text-[13px] font-medium text-ink-700";

/** Create goal / Edit goal. Editing also lists the savings added so far, so a mistaken one can be removed. */
export default function GoalDialog({ editing, onClose, onToast }: Props) {
  const { createGoal, updateGoal, deleteGoal, loadContributions, removeContribution } = useGoals();
  const uid = useId();
  const today = toISODate(new Date());

  const [name, setName] = useState(editing?.name ?? "");
  const [target, setTarget] = useState<number | null>(editing?.target ?? null);
  const [deadline, setDeadline] = useState(editing?.deadline ?? "");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [contribs, setContribs] = useState<GoalContribution[] | null>(null);
  const [removing, setRemoving] = useState<GoalContribution | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saved, setSaved] = useState(editing?.saved ?? 0);

  useEffect(() => {
    if (!editing) return;
    let cancelled = false;
    loadContributions(editing.id)
      .then((c) => !cancelled && setContribs(c))
      .catch(() => !cancelled && setContribs([]));
    return () => {
      cancelled = true;
    };
  }, [editing, loadContributions]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: Errors = {};
    if (name.trim().length < 2) next.name = "Enter a goal name (at least 2 characters).";
    if (!target || target <= 0) next.target = "Enter a target greater than 0.";
    else if (editing && target < saved) next.target = `The target can't be lower than the ${formatVnd(saved)} already saved.`;
    if (!deadline) next.deadline = "Pick a deadline.";
    else if (deadline < today && deadline !== editing?.deadline) next.deadline = "The deadline can't be in the past.";
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const f = { name: name.trim(), target: target as number, deadline };
      if (editing) {
        await updateGoal(editing.id, f);
        onToast("Goal updated", `${f.name} is saved.`);
      } else {
        await createGoal(f);
        onToast("Goal created", `${f.name}: ${formatVnd(f.target)} by ${formatDate(f.deadline)}.`);
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) setErrors({ name: err.fields.name, target: err.fields.target, deadline: err.fields.deadline });
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't save the goal. Please try again.");
      setSaving(false);
    }
  }

  async function onDelete() {
    if (!editing) return;
    setDeleting(true);
    try {
      await deleteGoal(editing.id);
      onToast("Goal deleted", `${editing.name} and its savings history were removed. Your balances are unchanged.`);
      onClose();
    } catch (err) {
      setConfirmDelete(false);
      setDeleting(false);
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't delete the goal. Please try again.");
    }
  }

  async function onRemoveContribution() {
    if (!editing || !removing) return;
    setRemoveBusy(true);
    try {
      const g = await removeContribution(editing.id, removing.id);
      setContribs((c) => (c ?? []).filter((x) => x.id !== removing.id));
      setSaved(g.saved);
      onToast("Savings removed", `${formatVnd(removing.amount)} was taken out of ${editing.name}.`);
      setRemoving(null);
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't remove it. Please try again.");
      setRemoving(null);
    } finally {
      setRemoveBusy(false);
    }
  }

  return (
    <Modal
      title={editing ? "Edit goal" : "Create goal"}
      description="Give your savings a name, an amount to reach and a date to reach it by."
      onClose={onClose}
      onSubmit={onSubmit}
      busy={saving}
      suspended={confirmDelete || !!removing}
    >
      <div className="mt-5 space-y-4">
        {formError && <Alert tone="error">{formError}</Alert>}
        <div>
          <label htmlFor={`${uid}-name`} className={label}>
            Goal name
          </label>
          <input
            id={`${uid}-name`}
            value={name}
            maxLength={40}
            placeholder="e.g. Emergency fund"
            aria-invalid={!!errors.name || undefined}
            onChange={(e) => {
              setName(e.target.value);
              setErrors((x) => ({ ...x, name: undefined }));
            }}
            className={`${field} ${errors.name ? "border-red-400" : "border-ink-200"}`}
          />
          {errors.name && (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.name}
            </p>
          )}
        </div>
        <div>
          <label htmlFor={`${uid}-target`} className={label}>
            Target amount
          </label>
          <MoneyInput
            id={`${uid}-target`}
            value={target}
            invalid={!!errors.target}
            placeholder="0"
            className="h-11 text-base"
            onChange={(v) => {
              setTarget(v);
              setErrors((x) => ({ ...x, target: undefined }));
            }}
          />
          {errors.target ? (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.target}
            </p>
          ) : (
            editing && <p className="mt-1.5 text-xs text-ink-500">{formatVnd(saved)} saved so far.</p>
          )}
        </div>
        <div>
          <label htmlFor={`${uid}-deadline`} className={label}>
            Deadline
          </label>
          <input
            id={`${uid}-deadline`}
            type="date"
            value={deadline}
            min={editing ? undefined : today}
            aria-invalid={!!errors.deadline || undefined}
            onChange={(e) => {
              setDeadline(e.target.value);
              setErrors((x) => ({ ...x, deadline: undefined }));
            }}
            className={`${field} ${errors.deadline ? "border-red-400" : "border-ink-200"}`}
          />
          {errors.deadline && (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.deadline}
            </p>
          )}
        </div>

        {editing && (
          <div>
            <h3 className={label}>Savings added</h3>
            {contribs === null ? (
              <p className="text-xs text-ink-500">Loading…</p>
            ) : contribs.length === 0 ? (
              <p className="text-xs text-ink-500">Nothing saved yet.</p>
            ) : (
              <ul className="max-h-40 divide-y divide-ink-100 overflow-y-auto rounded-xl border border-ink-200">
                {contribs.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium tabular-nums text-ink-900">{formatVnd(c.amount)}</p>
                      <p className="truncate text-xs text-ink-500">
                        {formatDate(c.date)}
                        {c.note ? ` · ${c.note}` : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${formatVnd(c.amount)} saved on ${formatDate(c.date)}`}
                      onClick={() => setRemoving(c)}
                      className="rounded-lg p-1.5 text-ink-400 hover:bg-red-50 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300"
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-3">
        <button
          type="submit"
          disabled={saving}
          className="h-11 rounded-xl bg-accent-600 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500"
        >
          {saving ? "Saving…" : editing ? "Save changes" : "Create goal"}
        </button>
        <button type="button" onClick={onClose} disabled={saving} className="h-11 rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60">
          Cancel
        </button>
        {editing && (
          <button type="button" onClick={() => setConfirmDelete(true)} disabled={saving} className="h-9 rounded-xl text-sm font-semibold text-red-600 transition hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
            Delete goal
          </button>
        )}
      </div>

      {confirmDelete && editing && (
        <ConfirmDialog
          title="Delete this goal?"
          body={`${editing.name} and its savings history will be removed. Your account balances aren't affected, because savings were never taken out of them.`}
          confirmLabel="Delete goal"
          busy={deleting}
          onConfirm={() => void onDelete()}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title="Remove this saving?"
          body={`${formatVnd(removing.amount)} saved on ${formatDate(removing.date)} will be taken out of ${editing?.name}.`}
          confirmLabel="Remove"
          busy={removeBusy}
          busyLabel="Removing…"
          onConfirm={() => void onRemoveContribution()}
          onCancel={() => setRemoving(null)}
        />
      )}
    </Modal>
  );
}
