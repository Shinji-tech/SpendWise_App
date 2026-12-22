/** Checks of the account balance and reconciliation maths against the Accounts design's numbers. Run: npm run test:accounts */
import assert from "node:assert/strict";
import { buildDemoTransfers, buildSeed, type Account } from "../src/lib/data";
import { accountBalances, reconcile, summarize } from "../src/lib/finance";

const now = new Date(2026, 9, 10); // 10 Oct 2026, the date of the design
const accounts: Account[] = [
  { id: "cash", name: "Cash", kind: "cash", last4: null, opening: 0 },
  { id: "vietcombank", name: "Vietcombank", kind: "bank", last4: "4826", opening: 0 },
  { id: "momo", name: "MoMo", kind: "ewallet", last4: null, opening: 0 },
];
const txns = buildSeed(now).map((t) => ({ ...t }));
const transfers = buildDemoTransfers(now).map((t, i) => ({ id: `t${i}`, ...t }));

const checks: [string, () => void][] = [
  ["the design's balances: Cash 850,000 / Vietcombank 13,950,000 / MoMo 80,000", () => {
    const b = accountBalances(accounts, transfers, txns);
    assert.equal(b.get("cash")!.balance, 850_000);
    assert.equal(b.get("vietcombank")!.balance, 13_950_000);
    assert.equal(b.get("momo")!.balance, 80_000);
  }],
  ["total balance 14,880,000 and it equals the sum of the accounts", () => {
    const b = accountBalances(accounts, transfers, txns);
    const sum = [...b.values()].reduce((a, x) => a + x.balance, 0);
    assert.equal(sum, 14_880_000);
    assert.equal(summarize(txns, now, [], 0).balance, 14_880_000);
  }],
  ["transfers don't change the total", () => {
    const without = [...accountBalances(accounts, [], txns).values()].reduce((a, x) => a + x.balance, 0);
    const withT = [...accountBalances(accounts, transfers, txns).values()].reduce((a, x) => a + x.balance, 0);
    assert.equal(without, withT);
  }],
  ["reconciliation: opening 7,200,000 + 12,000,000 - 4,320,000 = 14,880,000", () => {
    const r = reconcile(accounts, transfers, txns, now);
    assert.equal(r.opening, 7_200_000);
    assert.equal(r.income, 12_000_000);
    assert.equal(r.expenses, 4_320_000);
    assert.equal(r.current, 14_880_000);
    assert.equal(r.startLabel, "1 Oct");
    assert.equal(r.transfers.length, 2);
    assert.equal(r.transferTotal, 1_200_000);
  }],
  ["expenses this month per account: Cash 150,000, Bank 4,050,000, MoMo 120,000", () => {
    const r = reconcile(accounts, transfers, txns, now);
    assert.deepEqual(r.expensesByAccount, [{ id: "cash", amount: 150_000 }, { id: "vietcombank", amount: 4_050_000 }, { id: "momo", amount: 120_000 }]);
  }],
  ["receipt drafts are not counted in any account", () => {
    const b = accountBalances(accounts, transfers, txns);
    assert.equal(b.get("cash")!.expenses, 150_000); // the 2 cash drafts (32,000 + 75,000) are excluded
  }],
  ["starting balances count: they shift balances, the opening and the total", () => {
    const acc = accounts.map((a) => (a.id === "momo" ? { ...a, opening: 1_000_000 } : a));
    const b = accountBalances(acc, transfers, txns);
    assert.equal(b.get("momo")!.balance, 1_080_000);
    assert.equal(reconcile(acc, transfers, txns, now).opening, 8_200_000);
    assert.equal(summarize(txns, now, [], 1_000_000).balance, 15_880_000);
  }],
  ["a transfer can take an account below zero (records may be behind), and it still adds up", () => {
    const big = [{ id: "x", from: "momo", to: "cash", amount: 500_000, date: "2026-10-05", note: "" }];
    const b = accountBalances(accounts, big, txns);
    assert.equal(b.get("momo")!.balance, -620_000);
    assert.equal([...b.values()].reduce((a, x) => a + x.balance, 0), 14_880_000 - 1_200_000 + 1_200_000 - 0 + 0 - 0 + 0 - 0 + 0 - 0 + 0 + 0 + 0 - 0 + 0 - 0 + 0 - 0 + 1_200_000 - 1_200_000);
  }],
  ["transfers from other months are not listed in this month's reconciliation", () => {
    const old = [{ id: "o", from: "cash", to: "momo", amount: 1, date: "2026-09-30", note: "" }];
    assert.equal(reconcile(accounts, old, txns, now).transfers.length, 0);
  }],
  ["no accounts / no data: zeros, no crash", () => {
    const r = reconcile([], [], [], now);
    assert.deepEqual([r.opening, r.income, r.expenses, r.current], [0, 0, 0, 0]);
    assert.equal(accountBalances([], [], txns).size, 0);
  }],
];

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message.split("\n").slice(0, 6).join("\n      ")}`);
  }
}
console.log(failed ? `\n${failed} failed` : `\n${checks.length} passed`);
process.exit(failed ? 1 : 0);
