import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import AppShell from "@/components/AppShell";
import { BudgetsProvider } from "@/lib/budgets-store";
import { GoalsProvider } from "@/lib/goals-store";
import { TransactionsProvider } from "@/lib/store";
import { getCurrentUser } from "@/server/session";

// Reads the session cookie and the database on every request, so it must never be cached.
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  // The real login check. (Middleware only looks for a cookie; this verifies it against the database.)
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  return (
    <TransactionsProvider>
      <BudgetsProvider>
        <GoalsProvider>
          <AppShell user={user}>{children}</AppShell>
        </GoalsProvider>
      </BudgetsProvider>
    </TransactionsProvider>
  );
}
