import type { Account } from "@/lib/data";

/** "Cash on hand", "Bank · ending 4826", "E-wallet". */
export function accountSubtitle(a: Pick<Account, "kind" | "last4">): string {
  if (a.kind === "cash") return "Cash on hand";
  if (a.kind === "ewallet") return "E-wallet";
  return a.last4 ? `Bank · ending ${a.last4}` : "Bank account";
}
