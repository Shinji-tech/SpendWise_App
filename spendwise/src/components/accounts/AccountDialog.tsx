"use client";

import { useId, useState, type FormEvent } from "react";
import Alert from "@/components/Alert";
import Modal from "@/components/Modal";
import MoneyInput from "@/components/MoneyInput";
import { ChevronDownIcon } from "@/components/app-icons";
import { ApiClientError } from "@/lib/api";
import { useAccounts } from "@/lib/accounts-store";
import { ACCOUNT_KIND_LABEL, type Account, type AccountKind } from "@/lib/data";
import { formatVnd } from "@/lib/format";

type Props = {
  /** Present when editing. */
  editing?: Account;
  onClose: () => void;
  onDone?: (account: Account) => void;
  onToast: (title: string, description?: string, tone?: "success" | "error") => void;
};

const field =
  "h-11 w-full rounded-xl border bg-white px-3.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100";
const label = "mb-1.5 block text-[13px] font-medium text-ink-700";
type Errors = { name?: string; kind?: string; last4?: string; opening?: string };

/** Add account / Edit account. Balances are tracked by hand: nothing is connected to a bank. */
export default function AccountDialog({ editing, onClose, onDone, onToast }: Props) {
  const { createAccount, updateAccount } = useAccounts();
  const uid = useId();
  const [name, setName] = useState(editing?.name ?? "");
  const [kind, setKind] = useState<AccountKind>(editing?.kind ?? "bank");
  const [last4, setLast4] = useState(editing?.last4 ?? "");
  const [opening, setOpening] = useState<number | null>(editing ? editing.opening : null);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const clear = (k: keyof Errors) => setErrors((x) => ({ ...x, [k]: undefined }));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: Errors = {};
    const trimmed = name.trim().replace(/\s+/g, " ");
    if (!trimmed) next.name = "Enter a name for the account.";
    else if (trimmed.length > 40) next.name = "Keep the name under 40 characters.";
    if (kind !== "cash" && last4 && !/^\d{4}$/.test(last4)) next.last4 = "Enter just the last 4 digits, or leave it empty.";
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const form = { name: trimmed, kind, last4, opening: opening ?? 0 };
      const saved = editing ? await updateAccount(editing.id, form) : await createAccount(form);
      onToast(editing ? "Account updated" : "Account added", editing ? `${saved.name} was saved.` : `${saved.name} starts at ${formatVnd(saved.opening)}.`);
      onDone?.(saved);
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) setErrors({ name: err.fields.name, kind: err.fields.kind, last4: err.fields.last4, opening: err.fields.opening });
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't save the account. Please try again.");
      setSaving(false);
    }
  }

  return (
    <Modal
      title={editing ? "Edit account" : "Add account"}
      description="Cash, a bank account or an e-wallet. You enter the balances yourself."
      onClose={onClose}
      onSubmit={onSubmit}
      busy={saving}
    >
      <div className="mt-5 space-y-4">
        {formError && <Alert tone="error">{formError}</Alert>}
        <div>
          <label htmlFor={`${uid}-name`} className={label}>
            Account name
          </label>
          <input
            id={`${uid}-name`}
            value={name}
            maxLength={40}
            placeholder="e.g. Techcombank"
            aria-invalid={!!errors.name || undefined}
            onChange={(e) => {
              setName(e.target.value);
              clear("name");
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
          <label htmlFor={`${uid}-kind`} className={label}>
            Type
          </label>
          <div className="relative">
            <select
              id={`${uid}-kind`}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as AccountKind);
                clear("kind");
              }}
              className={`${field} appearance-none pr-10 ${errors.kind ? "border-red-400" : "border-ink-200"}`}
            >
              {(Object.keys(ACCOUNT_KIND_LABEL) as AccountKind[]).map((k) => (
                <option key={k} value={k}>
                  {ACCOUNT_KIND_LABEL[k]}
                </option>
              ))}
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" />
          </div>
        </div>

        {kind !== "cash" && (
          <div>
            <label htmlFor={`${uid}-last4`} className={label}>
              Last 4 digits <span className="font-normal text-ink-400">(optional)</span>
            </label>
            <input
              id={`${uid}-last4`}
              value={last4}
              inputMode="numeric"
              maxLength={4}
              placeholder="4826"
              aria-invalid={!!errors.last4 || undefined}
              onChange={(e) => {
                setLast4(e.target.value.replace(/\D/g, ""));
                clear("last4");
              }}
              className={`${field} ${errors.last4 ? "border-red-400" : "border-ink-200"}`}
            />
            {errors.last4 ? (
              <p role="alert" className="mt-1.5 text-xs text-red-600">
                {errors.last4}
              </p>
            ) : (
              <p className="mt-1.5 text-xs text-ink-500">Only the last four digits, to tell accounts apart. Never enter a full account number.</p>
            )}
          </div>
        )}

        <div>
          <label htmlFor={`${uid}-opening`} className={label}>
            Starting balance
          </label>
          <MoneyInput
            id={`${uid}-opening`}
            value={opening}
            invalid={!!errors.opening}
            placeholder="0"
            className="h-11 text-base"
            onChange={(v) => {
              setOpening(v);
              clear("opening");
            }}
          />
          {errors.opening ? (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.opening}
            </p>
          ) : (
            <p className="mt-1.5 text-xs text-ink-500">What the account held before the first transaction you record in it. Leave 0 if it started empty.</p>
          )}
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-3">
        <button
          type="submit"
          disabled={saving}
          className="h-11 rounded-xl bg-accent-600 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500"
        >
          {saving ? "Saving…" : editing ? "Save changes" : "Add account"}
        </button>
        <button type="button" onClick={onClose} disabled={saving} className="h-11 rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60">
          Cancel
        </button>
      </div>
    </Modal>
  );
}
