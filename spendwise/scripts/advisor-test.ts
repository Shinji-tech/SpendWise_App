/** Checks of the rule-based advisor against the Advisor design's example answers. Run: npm run test:advisor */
import assert from "node:assert/strict";
import { DEFAULT_CATEGORIES, type Budget, type Category, type Goal, type Transaction } from "../src/lib/data";
import { answerQuestion, SUGGESTIONS, type AdvisorContext } from "../src/lib/advisor";
import { summarize } from "../src/lib/finance";

let n = 0;
const t = (id: string, type: "income" | "expense", title: string, amount: number, date: string, category: string, status = "confirmed"): Transaction =>
  ({ id, type, title, note: "", amount, date, category, account: "cash", status, createdAt: n++ }) as Transaction;

const now = new Date(2026, 9, 10);
const txns: Transaction[] = [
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
  t("11", "expense", "Highlands Coffee", 75_000, "2026-10-09", "food", "needs_review"),
];
const budgets: Budget[] = [{ id: "b1", category: "food", limit: 200_000 }, { id: "b2", category: "housing", limit: 2_500_000 }];
const goal: Goal = { id: "g1", name: "Rainy day fund", target: 8_000_000, deadline: "2027-03-31", saved: 3_000_000, contributionCount: 2, firstContributionDate: "2026-08-01", lastContributionDate: "2026-09-01" };

const ctx = (over: Partial<AdvisorContext> & { b?: Budget[] } = {}): AdvisorContext => {
  const transactions = over.transactions ?? txns;
  return { transactions, summary: summarize(transactions, now, over.b ?? budgets), goals: over.goals ?? [goal], categories: over.categories ?? DEFAULT_CATEGORIES, now };
};
const ask = (q: string, c = ctx()) => answerQuestion(q, c);

const checks: [string, () => void][] = [
  ["offers the design's three questions", () => assert.deepEqual(SUGGESTIONS, ["How much did I spend on food this month?", "Compare this month with last month", "Am I on track for my goal?"])],
  ["food answer matches the design and excludes the draft", () => {
    const a = ask(SUGGESTIONS[0]);
    assert.match(a, /150,000đ on Food & drinks in October/);
    assert.match(a, /65,000đ at Highlands Coffee/);
    assert.match(a, /85,000đ at Circle K/);
    assert.match(a, /50,000đ remaining/);
    assert.match(a, /receipt draft is excluded/);
    assert.doesNotMatch(a, /225,000|75,000đ at/);
  }],
  ["compare answer says the periods differ", () => {
    const a = ask(SUGGESTIONS[1]);
    assert.match(a, /4,320,000đ for 1–10 Oct/);
    assert.match(a, /4,800,000đ for all of September/);
    assert.match(a, /periods differ/);
    assert.match(a, /too early to conclude/i);
  }],
  ["goal answer is grounded in the goal", () => {
    const a = ask(SUGGESTIONS[2]);
    assert.match(a, /Rainy day fund is at 3,000,000đ of 8,000,000đ/);
    assert.match(a, /31 Mar 2027/);
    assert.match(a, /can't see your future income/);
  }],
  ["no goals: says so instead of inventing one", () => assert.match(ask("Am I on track for my goal?", ctx({ goals: [] })), /haven't (set|created)|no (saving )?goals?/i)],
  ["no budget: food answer says so", () => assert.match(ask("How much did I spend on food?", ctx({ b: [] })), /haven't set a budget/)],
  ["no budgets: budget question points to Budgets", () => assert.match(ask("Which budget is over?", ctx({ b: [] })), /haven't set any budgets/)],
  ["last month category", () => {
    const a = ask("How much did I spend on housing last month?");
    assert.match(a, /3,000,000đ/);
    assert.match(a, /September/);
  }],
  ["receipts waiting for review are listed, not counted", () => {
    const a = ask("Do I have receipts to review?");
    assert.match(a, /1 receipt is waiting for review/);
    assert.match(a, /75,000đ/);
  }],
  ["empty data does not crash or invent figures", () => {
    const e = ctx({ transactions: [], goals: [], b: [] });
    for (const q of [...SUGGESTIONS, "balance", "income", "biggest expense", "overview", "xyzzy"]) {
      const a = answerQuestion(q, e);
      assert.ok(a.length > 10, q);
      assert.doesNotMatch(a, /NaN|undefined|Infinity/, q);
    }
  }],
  ["a custom category is found by its name, and a renamed built-in one by its new name", () => {
    const custom: Category[] = [...DEFAULT_CATEGORIES.filter((c) => c.id !== "shopping"), { id: "shopping", name: "Gadgets", type: "expense", icon: "bag" }, { id: "x1", name: "Pets", type: "expense", icon: "heart" }];
    const t2 = [...txns, t("20", "expense", "Pet shop", 120_000, "2026-10-08", "x1")];
    const a = answerQuestion("How much did I spend on pets this month?", { ...ctx({ transactions: t2, categories: custom }), summary: summarize(t2, now, budgets) });
    assert.match(a, /120,000đ on Pets in October/);
    assert.match(answerQuestion("how much on gadgets", ctx({ categories: custom })), /Gadgets/);
  }],
  ["a merged-away category is no longer matched (honest fallback, not a made-up number)", () => {
    const noFood = DEFAULT_CATEGORIES.filter((c) => c.id !== "food");
    assert.doesNotMatch(answerQuestion("How much did I spend on food this month?", ctx({ categories: noFood })), /Food & drinks/);
  }],
  ["unknown question gets an honest fallback", () => assert.match(ask("What's the weather like?"), /can't answer that from your records/)],
  ["odd input never produces NaN/undefined", () => {
    for (const q of ["", "   ", "???", "a".repeat(300), "<script>alert(1)</script>"]) assert.doesNotMatch(ask(q), /NaN|undefined|Infinity/);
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
