"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { signOut, type Session } from "@/lib/auth";
import { summarize, type Summary } from "@/lib/finance";
import { AdvisorProvider } from "@/lib/advisor-store";
import { useAccounts } from "@/lib/accounts-store";
import { useCategories } from "@/lib/categories-store";
import { useBudgets } from "@/lib/budgets-store";
import { useGoals } from "@/lib/goals-store";
import { useTransactions } from "@/lib/store";
import { MenuIcon, PlusIcon } from "./app-icons";
import TransactionDrawer, { type DrawerMode, type Prefill } from "./transactions/TransactionDrawer";
import AdvisorChat from "./dashboard/AdvisorChat";
import SearchBox from "./dashboard/SearchBox";
import Sidebar from "./Sidebar";
import UserMenu from "./UserMenu";
import { CheckIcon } from "./icons";

export default function AppShell({ children, user }: { children: ReactNode; user: Session }) {
  const router = useRouter();
  const tx = useTransactions();
  const bud = useBudgets();
  const gl = useGoals();
  const acc = useAccounts();
  const cat = useCategories();
  const { transactions, now } = tx;
  const budgets = bud.budgets;
  const ready = tx.ready && bud.ready && gl.ready && acc.ready && cat.ready;
  const error = tx.error ?? bud.error ?? gl.error ?? acc.error ?? cat.error;
  const reload = useCallback(async () => {
    await Promise.all([tx.reload(), bud.reload(), gl.reload(), acc.reload(), cat.reload()]);
  }, [tx.reload, bud.reload, gl.reload, acc.reload, cat.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const session = user; // checked on the server in (app)/layout.tsx
  const [navOpen, setNavOpen] = useState(false);
  const [drawer, setDrawer] = useState<DrawerMode | null>(null);
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [toast, setToast] = useState<{ title: string; description?: string; tone: "success" | "error" } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setNavOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);

  const showToast = useCallback((title: string, description?: string, tone: "success" | "error" = "success") => {
    setToast({ title, description, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const openingTotal = useMemo(() => acc.accounts.reduce((sum, a) => sum + a.opening, 0), [acc.accounts]);
  const summary = useMemo(() => summarize(transactions, now, budgets, openingTotal), [transactions, now, budgets, openingTotal]);
  const firstName = session.name.trim().split(/\s+/)[0] || "there";
  const openAdd = useCallback(() => setDrawer({ kind: "add" }), []);
  const openEdit = useCallback((id: string) => setDrawer({ kind: "edit", id }), []);
  const openScanned = useCallback((prefill: Prefill) => setDrawer({ kind: "add", prefill }), []);
  const shell = useMemo(
    () => ({ summary, firstName, openAdd, openEdit, openScanned, showToast }),
    [summary, firstName, openAdd, openEdit, openScanned, showToast],
  );

  if (!ready) {
    return <div className="min-h-screen bg-ink-100" aria-busy="true" />;
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink-100/60 px-4">
        <div role="alert" className="max-w-sm rounded-2xl border border-ink-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-ink-900">Couldn&apos;t load your data</h1>
          <p className="mt-1.5 text-sm text-ink-500">{error}</p>
          <button
            type="button"
            onClick={() => void reload()}
            className="mt-4 h-10 rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <AdvisorProvider context={{ transactions, summary, goals: gl.goals, categories: cat.categories, now }}>
      <div className="flex h-screen overflow-hidden bg-ink-100/60">
        {/* Sidebar: static on desktop, slide-over on mobile */}
        {navOpen && <div className="fixed inset-0 z-30 bg-ink-900/40 lg:hidden" onClick={() => setNavOpen(false)} aria-hidden="true" />}
        <aside
          className={`fixed inset-y-0 left-0 z-40 w-60 border-r border-ink-200 transition-transform duration-200 lg:static lg:z-auto lg:translate-x-0 ${
            navOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <Sidebar onNavigate={() => setNavOpen(false)} />
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b border-ink-200 bg-white px-4 sm:px-6">
            <button
              type="button"
              onClick={() => setNavOpen(true)}
              aria-label="Open menu"
              className="rounded-lg p-2 text-ink-700 hover:bg-ink-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400 lg:hidden"
            >
              <MenuIcon className="h-5 w-5" />
            </button>
            <div className="flex flex-1 justify-end sm:justify-start">
              <SearchBox />
            </div>
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-accent-600 px-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 sm:px-4"
            >
              <PlusIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Add transaction</span>
              <span className="sm:hidden">Add</span>
            </button>
            <UserMenu
              session={session}
              onSignOut={async () => {
                try {
                  await signOut(); // deletes the session on the server
                } finally {
                  router.push("/login");
                  router.refresh();
                }
              }}
            />
          </header>

          <main className="flex-1 overflow-y-auto px-4 py-3 sm:px-6">
            <div className="mx-auto max-w-[1280px]">
              <ShellContext.Provider value={shell}>{children}</ShellContext.Provider>
            </div>
          </main>
        </div>

        <AdvisorChat open={advisorOpen} onOpenChange={setAdvisorOpen} firstName={firstName} />

        {drawer && (
          <TransactionDrawer
            key={drawer.kind === "edit" ? drawer.id : "add"}
            mode={drawer}
            onClose={() => setDrawer(null)}
            onToast={showToast}
          />
        )}

        {toast && (
          <div
            role={toast.tone === "error" ? "alert" : "status"}
            className={`fixed bottom-6 left-1/2 z-[90] flex w-[min(92vw,420px)] -translate-x-1/2 animate-fade-up items-start gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-lg ${
              toast.tone === "error" ? "border-red-200 bg-red-50 text-red-700" : "border-emerald-200 bg-emerald-50 text-emerald-800"
            }`}
          >
            <CheckIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">{toast.title}</p>
              {toast.description && <p className="mt-0.5 text-[13px] opacity-90">{toast.description}</p>}
            </div>
          </div>
        )}
      </div>

    </AdvisorProvider>
  );
}

type ShellValue = {
  summary: Summary;
  firstName: string;
  /** Open the add-transaction drawer. */
  openAdd: () => void;
  /** Open the edit drawer for a transaction id. */
  openEdit: (id: string) => void;
  /** Open the add drawer filled in from a scanned receipt. */
  openScanned: (prefill: Prefill) => void;
  showToast: (title: string, description?: string, tone?: "success" | "error") => void;
};

const ShellContext = createContext<ShellValue | null>(null);

export function useShell() {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used inside <AppShell>");
  return ctx;
}
