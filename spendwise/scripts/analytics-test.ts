/** Checks of the Analytics calculations against the Analytics design's own numbers. Run: npm run test:analytics */
import assert from "node:assert/strict";
import type { Transaction } from "../src/lib/data";
import { analyze, monthChoices, previousMonthKey } from "../src/lib/analytics";

let n = 0;
const t = (id: string, type: "income" | "expense", title: string, amount: number, date: string, category: string, status = "confirmed"): Transaction =>
  ({ id, type, title, note: "", amount, date, category, account: "cash", status, createdAt: n++ }) as Transaction;

const now = new Date(2026, 9, 10); // 10 Oct 2026
const data: Transaction[] = [
  t("1", "income", "Salary", 12_000_000, "2026-09-01", "income"),
  t("2", "expense", "Monthly rent", 3_000_000, "2026-09-02", "housing"),
  t("3", "expense", "Misc", 1_800_000, "2026-09-15", "other"),
  t("4", "income", "Salary", 12_000_000, "2026-10-01", "income"),
  t("5", "expense", "Monthly rent", 3_000_000, "2026-10-02", "housing"),
  t("6", "expense", "EVN electricity", 600_000, "2026-10-03", "utilities"),
  t("7", "expense", "Shopee", 450_000, "2026-10-04", "shopping"),
  t("8", "expense", "Grab", 120_000, "2026-10-05", "transport"),
  t("9", "expense", "Circle K", 85_000, "2026-10-06", "food"),
  t("10", "expense", "Highlands Coffee", 65_000, "2026-10-07", "food"),
  t("11", "expense", "Highlands Coffee", 75_000, "2026-10-09", "food", "needs_review"), // a draft: must not count
];

const checks: [string, () => void][] = [
  ["the design's October numbers", () => {
    const a = analyze(data, "2026-10", now);
    assert.equal(a.selected.expenses, 4_320_000);
    assert.equal(a.selected.income, 12_000_000);
    assert.equal(a.selected.net, 7_680_000);
    assert.equal(a.selected.partial, true);
    assert.equal(a.selected.rangeLabel, "1–10 Oct");
    assert.equal(a.selected.label, "October 2026");
  }],
  ["category shares have one decimal and rank by amount", () => {
    const a = analyze(data, "2026-10", now);
    assert.deepEqual(a.slices.map((s) => [s.category, s.share]), [["housing", 69.4], ["utilities", 13.9], ["shopping", 10.4], ["food", 3.5], ["transport", 2.8]]);
    assert.equal(a.slices.find((s) => s.category === "food")?.count, 2);
  }],
  ["drafts never count (neither in totals nor merchants)", () => {
    const a = analyze(data, "2026-10", now);
    assert.equal(a.merchants.find((m) => m.name === "Highlands Coffee")?.amount, 65_000);
    assert.equal(a.merchants.find((m) => m.name === "Highlands Coffee")?.count, 1);
  }],
  ["top merchants are ranked by amount", () => {
    const a = analyze(data, "2026-10", now);
    assert.deepEqual(a.merchants.map((m) => m.name), ["Monthly rent", "EVN electricity", "Shopee", "Grab", "Circle K", "Highlands Coffee"]);
  }],
  ["month-to-month: September completed, expenses −480,000đ (−10%)", () => {
    const a = analyze(data, "2026-10", now);
    assert.equal(a.previous.expenses, 4_800_000);
    assert.equal(a.previous.net, 7_200_000);
    assert.equal(a.previous.partial, false);
    assert.equal(a.previous.rangeLabel, "1–30 Sep");
    assert.deepEqual(a.expenseChange, { amount: -480_000, pct: -10 });
    assert.deepEqual(a.incomeChange, { amount: 0, pct: 0 });
  }],
  ["no data in the previous month: no comparison, no divide by zero", () => {
    const a = analyze(data, "2026-09", now);
    assert.equal(a.previous.hasData, false);
    assert.equal(a.expenseChange, null);
  }],
  ["previous month with zero expenses gives an amount but no percentage", () => {
    const rows = [t("a", "income", "Salary", 1_000_000, "2026-08-01", "income"), t("b", "expense", "Rent", 500_000, "2026-09-01", "housing")];
    const a = analyze(rows, "2026-09", now);
    assert.deepEqual(a.expenseChange, { amount: 500_000, pct: null });
  }],
  ["January looks back to December of the year before", () => {
    assert.equal(previousMonthKey("2027-01"), "2026-12");
    assert.equal(previousMonthKey("2026-10"), "2026-09");
  }],
  ["merchant names are grouped ignoring case and spacing", () => {
    const rows = [t("a", "expense", "grab", 50_000, "2026-10-01", "transport"), t("b", "expense", " Grab  ", 70_000, "2026-10-02", "transport")];
    const a = analyze(rows, "2026-10", now);
    assert.equal(a.merchants.length, 1);
    assert.equal(a.merchants[0].amount, 120_000);
    assert.equal(a.merchants[0].count, 2);
  }],
  ["month choices: current month always, then months with data, newest first", () => {
    assert.deepEqual(monthChoices(data, now).map((m) => m.key), ["2026-10", "2026-09"]);
    assert.deepEqual(monthChoices([], now).map((m) => m.key), ["2026-10"]);
    const drafts = [t("z", "expense", "x", 1, "2026-03-01", "food", "needs_review")];
    assert.deepEqual(monthChoices(drafts, now).map((m) => m.key), ["2026-10"]);
  }],
  ["an empty month has zeros and no slices", () => {
    const a = analyze([], "2026-10", now);
    assert.equal(a.selected.hasData, false);
    assert.deepEqual(a.slices, []);
    assert.deepEqual(a.merchants, []);
  }],
];

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log("  ✓", name);
  } catch (e) {
    failed++;
    console.log("  ✗", name, "\n   ", (e as Error).message);
  }
}
console.log(`\n${checks.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
