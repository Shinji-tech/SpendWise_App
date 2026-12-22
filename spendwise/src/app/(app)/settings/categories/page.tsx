"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useShell } from "@/components/AppShell";
import Alert from "@/components/Alert";
import { ChevronDownIcon, EditIcon, PlusIcon } from "@/components/app-icons";
import { IconByKey } from "@/components/dashboard/categoryIcon";
import { ApiClientError } from "@/lib/api";
import { useCategories, type MergePreview } from "@/lib/categories-store";
import { CATEGORY_ICON_KEYS, CATEGORY_ICON_LABEL, type Category, type CategoryIconKey, type CategoryType } from "@/lib/data";
import { formatVnd, toISODate } from "@/lib/format";

const card = "rounded-2xl border border-ink-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-6";
const field =
  "h-11 w-full rounded-xl border bg-white px-3.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100";
const label = "mb-1.5 block text-[13px] font-medium text-ink-700";
const primaryBtn =
  "inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500";
const outlineBtn =
  "inline-flex h-11 items-center justify-center rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60";

function Select({ id, value, onChange, children, invalid }: { id: string; value: string; onChange: (v: string) => void; children: React.ReactNode; invalid?: boolean }) {
  return (
    <div className="relative">
      <select id={id} value={value} aria-invalid={invalid || undefined} onChange={(e) => onChange(e.target.value)} className={`${field} appearance-none pr-10 ${value ? "" : "text-ink-400"} ${invalid ? "border-red-400" : "border-ink-200"}`}>
        {children}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" />
    </div>
  );
}

const IconOptions = () => (
  <>
    <option value="" disabled>
      Select icon
    </option>
    {CATEGORY_ICON_KEYS.map((k) => (
      <option key={k} value={k} className="text-ink-900">
        {CATEGORY_ICON_LABEL[k]}
      </option>
    ))}
  </>
);

function Err({ children }: { children?: string }) {
  return children ? (
    <p role="alert" className="mt-1.5 text-xs text-red-600">
      {children}
    </p>
  ) : null;
}

/** Add category: name, type, icon. */
function AddForm({ onToast }: { onToast: ReturnType<typeof useShell>["showToast"] }) {
  const { createCategory } = useCategories();
  const uid = useId();
  const [name, setName] = useState("");
  const [type, setType] = useState<CategoryType>("expense");
  const [icon, setIcon] = useState<CategoryIconKey | "">("");
  const [errors, setErrors] = useState<{ name?: string; icon?: string; type?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: typeof errors = {};
    const trimmed = name.trim().replace(/\s+/g, " ");
    if (!trimmed) next.name = "Enter a category name.";
    else if (trimmed.length > 30) next.name = "Keep the name under 30 characters.";
    if (!icon) next.icon = "Choose an icon.";
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const c = await createCategory({ name: trimmed, type, icon: icon as CategoryIconKey });
      onToast("Category added", `${c.name} is now available for your ${c.type === "income" ? "income" : "transactions and budgets"}.`);
      setName("");
      setIcon("");
      setType("expense");
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) setErrors({ name: err.fields.name, icon: err.fields.icon, type: err.fields.type });
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't add the category. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className={card} aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`} className="text-[15px] font-semibold text-ink-900">
        Add category
      </h2>
      <div className="mt-4 space-y-4">
        {formError && <Alert tone="error">{formError}</Alert>}
        <div>
          <label htmlFor={`${uid}-name`} className={label}>
            Category name
          </label>
          <input id={`${uid}-name`} value={name} maxLength={30} placeholder="Enter a category name" aria-invalid={!!errors.name || undefined} onChange={(e) => { setName(e.target.value); setErrors((x) => ({ ...x, name: undefined })); }} className={`${field} ${errors.name ? "border-red-400" : "border-ink-200"}`} />
          <Err>{errors.name}</Err>
        </div>
        <div>
          <label htmlFor={`${uid}-type`} className={label}>
            Type
          </label>
          <Select id={`${uid}-type`} value={type} onChange={(v) => setType(v as CategoryType)}>
            <option value="expense">Expense</option>
            <option value="income">Income</option>
          </Select>
        </div>
        <div>
          <label htmlFor={`${uid}-icon`} className={label}>
            Icon
          </label>
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-50 text-accent-600" aria-hidden="true">
              <IconByKey icon={icon || "dots"} className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <Select id={`${uid}-icon`} value={icon} invalid={!!errors.icon} onChange={(v) => { setIcon(v as CategoryIconKey); setErrors((x) => ({ ...x, icon: undefined })); }}>
                <IconOptions />
              </Select>
            </div>
          </div>
          <Err>{errors.icon}</Err>
        </div>
      </div>
      <button type="submit" disabled={saving} className={`${primaryBtn} mt-5`}>
        {saving ? "Adding…" : "Add category"}
      </button>
    </form>
  );
}

/** Edit category: name and icon. The type can't change, because that would turn expenses into income. */
function EditForm({ category, onToast, onDone }: { category: Category | null; onToast: ReturnType<typeof useShell>["showToast"]; onDone: () => void }) {
  const { updateCategory } = useCategories();
  const uid = useId();
  // The page renders this with key={category id}, so each category starts with its own values already filled in.
  const [name, setName] = useState(category?.name ?? "");
  const [icon, setIcon] = useState<CategoryIconKey | "">(category?.icon ?? "");
  const [errors, setErrors] = useState<{ name?: string; icon?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const id = category?.id;

  useEffect(() => {
    if (id) nameRef.current?.focus();
  }, [id]);

  if (!category) {
    return (
      <section className={card} aria-labelledby={`${uid}-h`}>
        <h2 id={`${uid}-h`} className="text-[15px] font-semibold text-ink-900">
          Edit category
        </h2>
        <p className="mt-3 text-sm text-ink-500">Choose a category from the list to change its name or icon.</p>
      </section>
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving || !category) return;
    const next: typeof errors = {};
    const trimmed = name.trim().replace(/\s+/g, " ");
    if (!trimmed) next.name = "Enter a category name.";
    else if (trimmed.length > 30) next.name = "Keep the name under 30 characters.";
    if (!icon) next.icon = "Choose an icon.";
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const c = await updateCategory(category.id, { name: trimmed, icon: icon as CategoryIconKey });
      onToast("Category saved", `${c.name} was updated everywhere it is used.`);
      onDone();
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) setErrors({ name: err.fields.name, icon: err.fields.icon });
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't save the category. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className={card} aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`} className="text-[15px] font-semibold text-ink-900">
        Edit category
      </h2>
      <div className="mt-4 space-y-4">
        {formError && <Alert tone="error">{formError}</Alert>}
        <div>
          <label htmlFor={`${uid}-name`} className={label}>
            Category name
          </label>
          <input id={`${uid}-name`} ref={nameRef} value={name} maxLength={30} aria-invalid={!!errors.name || undefined} onChange={(e) => { setName(e.target.value); setErrors((x) => ({ ...x, name: undefined })); }} className={`${field} ${errors.name ? "border-red-400" : "border-ink-200"}`} />
          <Err>{errors.name}</Err>
          <p className="mt-1.5 text-xs text-ink-500">{category.type === "income" ? "Income" : "Expense"} category. The type can&apos;t be changed.</p>
        </div>
        <div>
          <label htmlFor={`${uid}-icon`} className={label}>
            Icon
          </label>
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-50 text-accent-600" aria-hidden="true">
              <IconByKey icon={icon || "dots"} className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <Select id={`${uid}-icon`} value={icon} invalid={!!errors.icon} onChange={(v) => { setIcon(v as CategoryIconKey); setErrors((x) => ({ ...x, icon: undefined })); }}>
                <IconOptions />
              </Select>
            </div>
          </div>
          <Err>{errors.icon}</Err>
        </div>
      </div>
      <div className="mt-5 grid gap-3">
        <button type="submit" disabled={saving} className={primaryBtn}>
          {saving ? "Saving…" : "Save category"}
        </button>
        <button type="button" onClick={onDone} disabled={saving} className={`${outlineBtn} w-full`}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a merge will do, in plain words. */
function mergeSummary(m: MergePreview, monthName: string): string[] {
  const kind = m.from.type === "income" ? "income records" : "expenses";
  const lines: string[] = [];
  const records = m.confirmedCount
    ? `${plural(m.confirmedCount, m.from.type === "income" ? "confirmed income record" : "confirmed expense")} (${formatVnd(m.confirmedAmount)}${m.confirmedThisMonth ? `, ${m.confirmedThisMonth} dated ${monthName}` : ""})`
    : `no confirmed ${kind}`;
  const drafts = m.draftCount ? ` and ${plural(m.draftCount, "receipt draft")}` : "";
  lines.push(m.confirmedCount || m.draftCount ? `This would move ${records}${drafts} into ${m.into.name}.` : `${m.from.name} has no records yet, so nothing needs to move.`);
  if (m.budgetOutcome === "moves") lines.push(`The ${m.from.name} budget (${formatVnd(m.fromBudget as number)} a month) would move to ${m.into.name}.`);
  if (m.budgetOutcome === "removed")
    lines.push(`Both categories have a budget. ${m.into.name} keeps its ${formatVnd(m.intoBudget as number)} limit and the ${m.from.name} budget (${formatVnd(m.fromBudget as number)}) is removed, so ${m.into.name} should be reviewed on the Budgets page.`);
  lines.push(`${m.from.name} would be removed. No totals change until you confirm.`);
  return lines;
}

function MergeCard({ onToast }: { onToast: ReturnType<typeof useShell>["showToast"] }) {
  const { categories, previewMerge, merge } = useCategories();
  const uid = useId();
  const [from, setFrom] = useState("");
  const [into, setInto] = useState("");
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "merge" | null>(null);
  const today = toISODate(new Date());
  const monthName = new Date().toLocaleString("en-US", { month: "long" });

  const fromCat = categories.find((c) => c.id === from);
  const targets = categories.filter((c) => c.id !== from && (!fromCat || c.type === fromCat.type));

  // A pending review no longer applies once either choice changes.
  const reset = () => {
    setPreview(null);
    setError(null);
  };

  async function onReview(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    reset();
    if (!from || !into) {
      setError(!from ? "Choose the category to merge from." : "Choose the category to merge into.");
      return;
    }
    setBusy("preview");
    try {
      setPreview(await previewMerge(from, into, today));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't review the merge. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function onConfirm() {
    if (!preview || busy) return;
    setBusy("merge");
    try {
      const m = await merge(preview.from.id, preview.into.id, today);
      onToast("Categories merged", `${m.from.name} was merged into ${m.into.name}.${m.confirmedCount || m.draftCount ? ` ${plural(m.confirmedCount + m.draftCount, "record")} moved.` : ""}`);
      setFrom("");
      setInto("");
      setPreview(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't merge the categories. Nothing was changed.");
      setPreview(null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={onReview} noValidate className={card} aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`} className="text-[15px] font-semibold text-ink-900">
        Merge categories
      </h2>
      <p className="mt-0.5 text-sm text-ink-500">Choose where existing records should move. To remove a category, merge it into another one.</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${uid}-from`} className={label}>
            Merge from
          </label>
          <Select id={`${uid}-from`} value={from} onChange={(v) => { setFrom(v); setInto(""); reset(); }}>
            <option value="" disabled>
              Select category
            </option>
            {categories.map((c) => (
              <option key={c.id} value={c.id} className="text-ink-900">
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor={`${uid}-into`} className={label}>
            Merge into
          </label>
          <Select id={`${uid}-into`} value={into} onChange={(v) => { setInto(v); reset(); }}>
            <option value="" disabled>
              {from ? "Select category" : "Choose “Merge from” first"}
            </option>
            {targets.map((c) => (
              <option key={c.id} value={c.id} className="text-ink-900">
                {c.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {from && targets.length === 0 && <p className="mt-2 text-xs text-ink-500">There is no other {fromCat?.type} category to merge into. Add one first.</p>}

      {error && (
        <div className="mt-4">
          <Alert tone="error">{error}</Alert>
        </div>
      )}

      {preview && (
        <div role="region" aria-label="Review before merging" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5">
          <h3 className="text-sm font-semibold text-amber-900">Review before merging</h3>
          <div className="mt-1 space-y-1 text-[13px] leading-5 text-amber-900">
            {mergeSummary(preview, monthName).map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2.5">
            <button type="button" onClick={() => void onConfirm()} disabled={busy !== null} className="inline-flex h-10 items-center rounded-xl bg-amber-600 px-4 text-sm font-semibold text-white transition hover:bg-amber-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-amber-200 disabled:opacity-60">
              {busy === "merge" ? "Merging…" : `Merge ${preview.from.name} into ${preview.into.name}`}
            </button>
            <button type="button" onClick={reset} disabled={busy !== null} className="inline-flex h-10 items-center rounded-xl border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-800 transition hover:bg-amber-100 focus:outline-none focus-visible:ring-4 focus-visible:ring-amber-200 disabled:opacity-60">
              Cancel
            </button>
          </div>
        </div>
      )}

      {!preview && (
        <button type="submit" disabled={busy !== null} className={`${outlineBtn} mt-4`}>
          {busy === "preview" ? "Reviewing…" : "Review merge"}
        </button>
      )}
    </form>
  );
}

export default function CategoriesPage() {
  const { showToast } = useShell();
  const { categories, expense, income } = useCategories();
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = categories.find((c) => c.id === editingId) ?? null;
  const addRef = useRef<HTMLDivElement>(null);

  return (
    <div className="space-y-4 pb-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Categories</h1>
          <p className="mt-1 text-sm text-ink-500">
            <Link href="/settings" className="font-medium text-accent-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400">
              Settings
            </Link>{" "}
            / Categories · Organize your personal records.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            addRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
            addRef.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
          }}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
        >
          <PlusIcon className="h-4 w-4" />
          Add category
        </button>
      </div>

      <section className={card} aria-labelledby="list-h">
        <h2 id="list-h" className="text-[15px] font-semibold text-ink-900">
          Your categories
        </h2>
        <p className="mt-0.5 text-xs text-ink-500">
          {plural(expense.length, "expense category", "expense categories")} and {plural(income.length, "income category", "income categories")}
        </p>
        <ul className="mt-3 divide-y divide-ink-100" aria-label="Your categories">
          {categories.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-3" data-category={c.id}>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-50 text-accent-600">
                <IconByKey icon={c.icon} className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink-900">{c.name}</p>
                <p className="text-xs text-ink-500">{c.type === "income" ? "Income" : "Expense"}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingId(c.id)}
                aria-label={`Edit ${c.name}`}
                className="rounded-lg p-2 text-ink-500 hover:bg-ink-100 hover:text-accent-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400"
              >
                <EditIcon className="h-[18px] w-[18px]" />
              </button>
            </li>
          ))}
        </ul>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <div ref={addRef}>
          <AddForm onToast={showToast} />
        </div>
        <EditForm key={editing?.id ?? "none"} category={editing} onToast={showToast} onDone={() => setEditingId(null)} />
      </div>

      <MergeCard onToast={showToast} />
    </div>
  );
}
