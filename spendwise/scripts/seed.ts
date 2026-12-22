/**
 * Creates a demo account with sample data, so you can log in right away.
 *
 *   npm run db:seed    adds the demo account if it doesn't exist (safe to run again)
 *   npm run db:reset   deletes the demo account's data and re-creates it
 *
 * Accounts you register yourself start empty and are never touched by this script.
 */
import { buildDemoGoals, buildDemoTransfers, buildSeed, DEMO_BUDGETS } from "../src/lib/data";
import { createDefaultCategories } from "../src/server/categories";
import { createDefaultAccounts, createTransfer, listTransfers } from "../src/server/accounts";
import { createBudget, listBudgets } from "../src/server/budgets";
import { addContribution, createGoal, listGoals } from "../src/server/goals";
import { getDb } from "../src/server/db";
import { createTransaction } from "../src/server/transactions";
import { hashPassword, newId } from "../src/server/security";

const DEMO = { name: "Linh Nguyen", email: "demo@spendwise.app", password: "Demo1234" };

async function main() {
  const reset = process.argv.includes("--reset");
  const db = getDb();

  let user = db.prepare("SELECT id FROM users WHERE email = ?").get(DEMO.email) as { id: string } | undefined;
  if (user && reset) {
    db.prepare("DELETE FROM users WHERE id = ?").run(user.id); // cascades to sessions and transactions
    user = undefined;
  }
  if (!user) {
    const id = newId();
    db.prepare("INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
      id,
      DEMO.name,
      DEMO.email,
      await hashPassword(DEMO.password),
      Date.now(),
    );
    createDefaultAccounts(id);
    createDefaultCategories(id);
    user = { id };
  }
  // Demo bank account: show the "ending 4826" detail from the Accounts design.
  db.prepare("UPDATE accounts SET last4 = '4826' WHERE user_id = ? AND id = 'vietcombank' AND last4 IS NULL").run(user.id);

  const has = db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(user.id) as { n: number };
  if (has.n > 0) {
    console.log(`Demo account already has ${has.n} transactions. Use "npm run db:reset" to start over.`);
  } else {
    const rows = buildSeed(new Date());
    // Insert through the same function the API uses, so line items and receipt details are stored too.
    db.transaction(() => {
      for (const t of rows) {
        const saved = createTransaction(
          user!.id,
          { type: t.type, title: t.title, note: t.note, amount: t.amount, date: t.date, category: t.category, account: t.account, status: t.status },
          t.details,
        );
        db.prepare(
          "UPDATE transactions SET receipt_name = ?, receipt_size = ?, receipt_kind = ?, created_at = ?, updated_at = ? WHERE id = ?",
        ).run(t.receipt?.name ?? null, t.receipt?.size ?? null, t.receipt?.kind ?? null, t.createdAt, t.createdAt, saved.id);
      }
    })();
    console.log(`Added ${rows.length} sample transactions.`);
  }

  if (listTransfers(user.id).length === 0) {
    const transfers = buildDemoTransfers(new Date());
    for (const t of transfers) createTransfer(user.id, t);
    console.log(`Added ${transfers.length} sample transfers.`);
  }

  if (listBudgets(user.id).length === 0) {
    for (const b of DEMO_BUDGETS) createBudget(user.id, b.category, b.limit);
    console.log(`Added ${DEMO_BUDGETS.length} sample budgets.`);
  }

  if (listGoals(user.id).length === 0) {
    const goals = buildDemoGoals(new Date());
    for (const g of goals) {
      const created = createGoal(user.id, g.name, g.target, g.deadline);
      for (const c of g.contributions) addContribution(user.id, created.id, c.amount, c.date, "");
    }
    console.log(`Added ${goals.length} sample saving goals.`);
  }

  console.log(`\nDemo login:\n  email:    ${DEMO.email}\n  password: ${DEMO.password}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
