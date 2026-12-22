"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import Alert from "@/components/Alert";
import Modal from "@/components/Modal";
import MoneyInput from "@/components/MoneyInput";
import { ChevronDownIcon } from "@/components/app-icons";
import { ApiClientError } from "@/lib/api";
import { useAccounts } from "@/lib/accounts-store";
import type { AccountId } from "@/lib/data";
import { accountBalances } from "@/lib/finance";
import { formatVnd, toISODate } from "@/lib/format";
import { useTransactions } from "@/lib/store";

type Props = {
  /** Pre-select the account the money comes from. */
  fromId?: AccountId;
  onClose: () => void;
  onToast: (title: string, description?: string, tone?: "success" | "error") => void;
};

const field =
  "h-11 w-full rounded-xl border bg-white px-3.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100";
const label = "mb-1.5 block text-[13px] font-medium text-ink-700";
type Errors = { from?: string; to?: string; amount?: string; date?: string };

/** Move money between two of your own accounts. It is not income or an expense, so totals, budgets and charts don't change. */
export default function TransferDialog({ fromId, onClose, onToast }: Props) {
  const { accounts, transfers, createTransfer } = useAccounts();
  const { transactions } = useTransactions();
  const uid = useId();
  const today = toISODate(new Date());
  const balances = useMemo(() => accountBalances(accounts, transfers, transactions), [accounts, transfers, transactions]);

  const [from, setFrom] = useState<AccountId>(fromId ?? "");
  const [to, setTo] = useState<AccountId>("");
  const [amount, setAmount] = useState<number | null>(null);
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const clear = (k: keyof Errors) => setErrors((x) => ({ ...x, [k]: undefined }));

  const fromAcc = accounts.find((a) => a.id === from);
  const fromBalance = from ? balances.get(from)?.balance ?? 0 : null;
  const overdraw = fromAcc && amount && fromBalance !== null && amount > fromBalance;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: Errors = {};
    if (!from) next.from = "Choose the account the money comes from.";
    if (!to) next.to = "Choose the account the money goes to.";
    else if (to === from) next.to = "Choose a different account: a transfer moves money between two accounts.";
    if (!amount || amount <= 0) next.amount = "Enter an amount greater than 0.";
    if (!date) next.date = "Pick a date.";
    else if (date > today) next.date = "The date can't be in the future.";
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      await createTransfer({ from, to, amount: amount as number, date, note: note.trim() });
      onToast("Transfer recorded", `${formatVnd(amount as number)} from ${fromAcc?.name} to ${accounts.find((a) => a.id === to)?.name}. Your total balance is unchanged.`);
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) setErrors({ from: err.fields.from, to: err.fields.to, amount: err.fields.amount, date: err.fields.date });
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't record the transfer. Please try again.");
      setSaving(false);
    }
  }

  const select = (id: string, value: string, onChange: (v: string) => void, placeholder: string, error?: string, exclude?: string) => (
    <div className="relative">
      <select
        id={id}
        value={value}
        aria-invalid={!!error || undefined}
        onChange={(e) => onChange(e.target.value)}
        className={`${field} appearance-none pr-10 ${value ? "" : "text-ink-400"} ${error ? "border-red-400" : "border-ink-200"}`}
      >
        <option value="" disabled>
          {placeholder}
        </option>
        {accounts
          .filter((a) => a.id !== exclude)
          .map((a) => (
            <option key={a.id} value={a.id} className="text-ink-900">
              {a.name}
            </option>
          ))}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" />
    </div>
  );

  return (
    <Modal title="Transfer between accounts" description="Move money you already have. Your total balance stays the same." onClose={onClose} onSubmit={onSubmit} busy={saving}>
      <div className="mt-5 space-y-4">
        {formError && <Alert tone="error">{formError}</Alert>}
        {accounts.length < 2 && <Alert tone="info">You need at least two accounts to make a transfer. Add another account first.</Alert>}

        <div>
          <label htmlFor={`${uid}-from`} className={label}>
            From
          </label>
          {select(`${uid}-from`, from, (v) => { setFrom(v); if (v === to) setTo(""); clear("from"); }, "Select account", errors.from)}
          {errors.from ? (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.from}
            </p>
          ) : (
            fromBalance !== null && <p className="mt-1.5 text-xs text-ink-500">Balance: {formatVnd(fromBalance)}</p>
          )}
        </div>

        <div>
          <label htmlFor={`${uid}-to`} className={label}>
            To
          </label>
          {select(`${uid}-to`, to, (v) => { setTo(v); clear("to"); }, "Select account", errors.to, from)}
          {errors.to && (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.to}
            </p>
          )}
        </div>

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
              clear("amount");
            }}
          />
          {errors.amount && (
            <p role="alert" className="mt-1.5 text-xs text-red-600">
              {errors.amount}
            </p>
          )}
          {overdraw && !errors.amount && (
            <p className="mt-1.5 text-xs text-amber-700">
              That is more than the {formatVnd(fromBalance as number)} recorded in {fromAcc?.name}. You can still save it if your records are behind.
            </p>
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
              clear("date");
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
            Note <span className="font-normal text-ink-400">(optional)</span>
          </label>
          <input id={`${uid}-note`} value={note} maxLength={200} placeholder="e.g. Cash withdrawal" onChange={(e) => setNote(e.target.value)} className={`${field} border-ink-200`} />
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-3">
        <button
          type="submit"
          disabled={saving || accounts.length < 2}
          className="h-11 rounded-xl bg-accent-600 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500"
        >
          {saving ? "Saving…" : "Record transfer"}
        </button>
        <button type="button" onClick={onClose} disabled={saving} className="h-11 rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60">
          Cancel
        </button>
      </div>
    </Modal>
  );
}
