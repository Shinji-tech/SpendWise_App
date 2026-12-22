"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { useShell } from "@/components/AppShell";
import Alert from "@/components/Alert";
import Modal from "@/components/Modal";
import { ChevronDownIcon, LogoutIcon } from "@/components/app-icons";
import { api, ApiClientError } from "@/lib/api";
import { signOut } from "@/lib/auth";
import { toISODate } from "@/lib/format";
import { dateRange, type DatePreset } from "@/lib/transactions";

const card = "rounded-2xl border border-ink-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-6";
const field =
  "h-11 w-full rounded-xl border bg-white px-3.5 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100 disabled:bg-ink-100 disabled:text-ink-500";
const label = "mb-1.5 block text-[13px] font-medium text-ink-700";
const primaryBtn =
  "inline-flex h-11 w-full items-center justify-center rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-500";

type Profile = { name: string; email: string; currency: string; language: string };

function Select({ id, value, onChange, children, disabled }: { id: string; value: string; onChange: (v: string) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <div className="relative">
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${field} appearance-none border-ink-200 pr-10`}>
        {children}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" />
    </div>
  );
}

const Err = ({ children }: { children?: string }) =>
  children ? (
    <p role="alert" className="mt-1.5 text-xs text-red-600">
      {children}
    </p>
  ) : null;

function ProfileCard({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const { showToast } = useShell();
  const router = useRouter();
  const uid = useId();
  const [name, setName] = useState(profile.name);
  const [email, setEmail] = useState(profile.email);
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ name?: string; email?: string; currentPassword?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const emailChanged = email.trim().toLowerCase() !== profile.email;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setErrors({});
    setFormError(null);
    setSaving(true);
    try {
      const { profile: p } = await api<{ profile: Profile }>("/api/user", { method: "PATCH", body: { name, email, currentPassword: password } });
      onSaved(p);
      setName(p.name);
      setEmail(p.email);
      setPassword("");
      router.refresh(); // the name in the top bar and the greeting come from the server
      showToast("Profile saved", emailChanged ? "Use your new email the next time you log in." : "Your name was updated.");
    } catch (err) {
      if (err instanceof ApiClientError && err.fields) setErrors({ name: err.fields.name, email: err.fields.email, currentPassword: err.fields.currentPassword });
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't save your profile. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className={card} aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`} className="text-[15px] font-semibold text-ink-900">
        Profile
      </h2>
      <div className="mt-4 space-y-4">
        {formError && !errors.name && !errors.email && !errors.currentPassword && <Alert tone="error">{formError}</Alert>}
        <div>
          <label htmlFor={`${uid}-name`} className={label}>
            Name
          </label>
          <input id={`${uid}-name`} value={name} maxLength={80} autoComplete="name" aria-invalid={!!errors.name || undefined} onChange={(e) => { setName(e.target.value); setErrors((x) => ({ ...x, name: undefined })); }} className={`${field} ${errors.name ? "border-red-400" : "border-ink-200"}`} />
          <Err>{errors.name}</Err>
        </div>
        <div>
          <label htmlFor={`${uid}-email`} className={label}>
            Email
          </label>
          <input id={`${uid}-email`} type="email" value={email} maxLength={254} autoComplete="email" aria-invalid={!!errors.email || undefined} onChange={(e) => { setEmail(e.target.value); setErrors((x) => ({ ...x, email: undefined })); }} className={`${field} ${errors.email ? "border-red-400" : "border-ink-200"}`} />
          <Err>{errors.email}</Err>
        </div>
        {emailChanged && (
          <div>
            <label htmlFor={`${uid}-pw`} className={label}>
              Current password
            </label>
            <input id={`${uid}-pw`} type="password" value={password} autoComplete="current-password" aria-invalid={!!errors.currentPassword || undefined} onChange={(e) => { setPassword(e.target.value); setErrors((x) => ({ ...x, currentPassword: undefined })); }} className={`${field} ${errors.currentPassword ? "border-red-400" : "border-ink-200"}`} />
            {errors.currentPassword ? <Err>{errors.currentPassword}</Err> : <p className="mt-1.5 text-xs text-ink-500">Needed to change your email, because it is how you log in and reset your password.</p>}
          </div>
        )}
      </div>
      <button type="submit" disabled={saving} className={`${primaryBtn} mt-5`}>
        {saving ? "Saving…" : "Save profile"}
      </button>
    </form>
  );
}

function PreferencesCard({ profile, onSaved }: { profile: Profile; onSaved: (p: Profile) => void }) {
  const { showToast } = useShell();
  const uid = useId();
  const [currency, setCurrency] = useState(profile.currency);
  const [language, setLanguage] = useState(profile.language);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setFormError(null);
    setSaving(true);
    try {
      const { profile: p } = await api<{ profile: Profile }>("/api/user/preferences", { method: "PATCH", body: { currency, language } });
      onSaved(p);
      showToast("Preferences saved", "Amounts display as 65,000đ and dates use day, month and year.");
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : "Couldn't save your preferences. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className={card} aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`} className="text-[15px] font-semibold text-ink-900">
        Preferences
      </h2>
      <div className="mt-4 space-y-4">
        {formError && <Alert tone="error">{formError}</Alert>}
        <div>
          <label htmlFor={`${uid}-cur`} className={label}>
            Currency
          </label>
          <Select id={`${uid}-cur`} value={currency} onChange={setCurrency}>
            <option value="VND">VND · Vietnamese đồng (đ)</option>
          </Select>
        </div>
        <div>
          <label htmlFor={`${uid}-lang`} className={label}>
            Language
          </label>
          <Select id={`${uid}-lang`} value={language} onChange={setLanguage}>
            <option value="en">English</option>
          </Select>
        </div>
        <p className="text-xs text-ink-500">Amounts display as 65,000đ. Dates use day, month and year. Other currencies and languages aren&apos;t available yet.</p>
      </div>
      <button type="submit" disabled={saving} className={`${primaryBtn} mt-5`}>
        {saving ? "Saving…" : "Save preferences"}
      </button>
    </form>
  );
}

const RANGES: { value: DatePreset; label: string }[] = [
  { value: "all", label: "All time" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "last_3_months", label: "Last 3 months" },
  { value: "this_year", label: "This year" },
  { value: "custom", label: "Custom range" },
];

function ExportCard() {
  const { showToast } = useShell();
  const uid = useId();
  const [preset, setPreset] = useState<DatePreset>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const today = toISODate(new Date());

  async function onExport(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const r = dateRange({ preset, from, to }, new Date());
    if (preset === "custom" && r.from && r.to && r.from > r.to) {
      setError("The start date must be before the end date.");
      return;
    }
    setBusy(true);
    try {
      const qs = new URLSearchParams();
      if (r.from) qs.set("from", r.from);
      if (r.to) qs.set("to", r.to);
      const res = await fetch(`/api/export?${qs}`, { credentials: "same-origin" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Couldn't export your data. Please try again.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `spendwise-export-${today}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      showToast("Export ready", "Your data was downloaded as a ZIP file of CSV files.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't export your data. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onExport} noValidate className={card} aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`} className="text-[15px] font-semibold text-ink-900">
        Export your data
      </h2>
      <p className="mt-0.5 text-sm text-ink-500">Keep a copy of your transactions, budgets, goals and accounts.</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${uid}-fmt`} className={label}>
            Format
          </label>
          <Select id={`${uid}-fmt`} value="csv" onChange={() => {}}>
            <option value="csv">CSV</option>
          </Select>
        </div>
        <div>
          <label htmlFor={`${uid}-range`} className={label}>
            Date range
          </label>
          <Select id={`${uid}-range`} value={preset} onChange={(v) => { setPreset(v as DatePreset); setError(null); }}>
            {RANGES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {preset === "custom" && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`${uid}-from`} className={label}>
              From
            </label>
            <input id={`${uid}-from`} type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} className={`${field} border-ink-200`} />
          </div>
          <div>
            <label htmlFor={`${uid}-to`} className={label}>
              To
            </label>
            <input id={`${uid}-to`} type="date" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} className={`${field} border-ink-200`} />
          </div>
        </div>
      )}
      {error && (
        <div className="mt-4">
          <Alert tone="error">{error}</Alert>
        </div>
      )}
      <button type="submit" disabled={busy} className={`${primaryBtn} mt-5 sm:w-auto`}>
        {busy ? "Preparing…" : "Export data"}
      </button>
      <p className="mt-2 text-xs text-ink-500">Receipt images are included in a separate folder when available. The date range applies to transactions, transfers and goal savings.</p>
    </form>
  );
}

function DeleteDialog({ onClose }: { onClose: () => void }) {
  const uid = useId();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!password) {
      setError("Enter your password to continue.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api("/api/user", { method: "DELETE", body: { password }, redirectOn401: false });
      window.location.assign("/login?deleted=1"); // a full page load drops everything held in memory
    } catch (err) {
      setError(err instanceof ApiClientError ? err.fields?.password ?? err.message : "Couldn't delete the account. Please try again.");
      setBusy(false);
    }
  }

  return (
    <Modal title="Delete your account?" description="This permanently deletes your profile and every record. It can't be undone." onClose={onClose} onSubmit={onSubmit} busy={busy}>
      <div className="mt-5 space-y-4">
        <Alert tone="error">All your transactions, receipts, budgets, goals, accounts and categories will be deleted. Export your data first if you want a copy.</Alert>
        <div>
          <label htmlFor={`${uid}-pw`} className={label}>
            Confirm your password
          </label>
          <input id={`${uid}-pw`} type="password" value={password} autoComplete="current-password" aria-invalid={!!error || undefined} onChange={(e) => { setPassword(e.target.value); setError(null); }} className={`${field} ${error ? "border-red-400" : "border-ink-200"}`} />
          <Err>{error ?? undefined}</Err>
        </div>
      </div>
      <div className="mt-6 grid gap-3">
        <button type="submit" disabled={busy} className="h-11 rounded-xl bg-red-600 text-sm font-semibold text-white transition hover:bg-red-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-200 disabled:opacity-60">
          {busy ? "Deleting…" : "Delete my account"}
        </button>
        <button type="button" onClick={onClose} disabled={busy} className="h-11 rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60">
          Cancel
        </button>
      </div>
    </Modal>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let live = true;
    api<{ profile: Profile }>("/api/user")
      .then((d) => live && setProfile(d.profile))
      .catch((err) => live && setLoadError(err instanceof ApiClientError ? err.message : "Couldn't load your settings."));
    return () => {
      live = false;
    };
  }, []);

  async function onLogout() {
    try {
      await signOut();
    } finally {
      router.push("/login");
      router.refresh();
    }
  }

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Settings</h1>
        <p className="mt-1 text-sm text-ink-500">Your profile, preferences and personal data.</p>
      </div>

      {loadError && <Alert tone="error">{loadError}</Alert>}

      {profile ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <ProfileCard profile={profile} onSaved={setProfile} />
          <PreferencesCard profile={profile} onSaved={setProfile} />
        </div>
      ) : (
        !loadError && <div className={`${card} h-48 animate-pulse bg-ink-100/60`} aria-busy="true" />
      )}

      <section className={card} aria-labelledby="cat-h">
        <h2 id="cat-h" className="text-[15px] font-semibold text-ink-900">
          Categories management
        </h2>
        <p className="mt-0.5 text-sm text-ink-500">Personalize the categories used in your transactions and budgets.</p>
        <Link href="/settings/categories" className="mt-4 inline-flex h-10 items-center rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200">
          Manage categories
        </Link>
        <p className="mt-2 text-xs text-ink-500">Add, edit or merge categories. Changes affect only your records.</p>
      </section>

      <ExportCard />

      <section className="rounded-2xl border border-red-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-6" aria-labelledby="del-h">
        <h2 id="del-h" className="text-[15px] font-semibold text-ink-900">
          Delete account
        </h2>
        <p className="mt-0.5 text-sm text-ink-500">Permanently delete your SpendWise profile and all personal records.</p>
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] leading-5 text-red-700">
          <p className="font-semibold">This action can&apos;t be undone.</p>
          <p>Export your data before deleting your account. You&apos;ll be asked to confirm your password.</p>
        </div>
        <button type="button" onClick={() => setDeleting(true)} className="mt-4 inline-flex h-10 items-center rounded-xl border border-red-200 bg-white px-4 text-sm font-semibold text-red-600 transition hover:bg-red-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-100">
          Delete account
        </button>
      </section>

      <button type="button" onClick={() => void onLogout()} className="inline-flex h-10 items-center gap-2 rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-700 transition hover:bg-ink-100 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200">
        <LogoutIcon className="h-4 w-4" />
        Log out
      </button>

      {deleting && <DeleteDialog onClose={() => setDeleting(false)} />}
    </div>
  );
}
