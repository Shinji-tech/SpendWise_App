import type { LineItem, ReceiptDetails } from "@/lib/data";
import { fail } from "./validation";

const MAX_MONEY = 100_000_000_000;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const money = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_MONEY ? v : null;

/**
 * What the receipt printed. Optional on create; anything missing or doubtful becomes null
 * (the form never guesses), but wrong-shaped input is rejected with a clear message.
 */
export function parseDetails(input: unknown): ReceiptDetails | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) fail({ details: "Receipt details are in the wrong format." });
  const d = input as Record<string, unknown>;

  const rawItems = d.items ?? [];
  if (!Array.isArray(rawItems)) fail({ details: "Receipt items must be a list." });
  if (rawItems.length > 100) fail({ details: "A receipt can have at most 100 items." });

  const items: LineItem[] = rawItems.map((raw, i) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const name = text(r.name, 100);
    const quantity = typeof r.quantity === "number" && Number.isFinite(r.quantity) && r.quantity > 0 && r.quantity <= 100_000 ? r.quantity : null;
    const total = money(r.total);
    if (!name || quantity === null || total === null) fail({ details: `Item ${i + 1} needs a name, a quantity above 0 and a total.` });
    return { name, quantity, unitPrice: money(r.unitPrice), total };
  });

  const time = typeof d.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(d.time) ? d.time : null;
  return {
    address: text(d.address, 200) || null,
    time,
    number: text(d.number, 40) || null,
    subtotal: money(d.subtotal),
    tax: money(d.tax),
    discount: money(d.discount),
    items,
  };
}
