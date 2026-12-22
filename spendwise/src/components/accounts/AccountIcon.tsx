import { AccountsIcon, PhoneIcon, WalletIcon } from "../app-icons";
import type { AccountKind } from "@/lib/data";

/** Cash = wallet, bank = building, e-wallet = phone. */
export default function AccountIcon({ kind, className }: { kind: AccountKind; className?: string }) {
  if (kind === "cash") return <WalletIcon className={className} />;
  if (kind === "ewallet") return <PhoneIcon className={className} />;
  return <AccountsIcon className={className} />;
}
