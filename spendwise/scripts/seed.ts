/**
 * Creates a demo account with sample data, so you can log in right away.
 *
 *   npm run db:seed    adds the demo account if it doesn't exist (safe to run again)
 *   npm run db:reset   deletes the demo account's data and re-creates it
 *
 * Accounts you register yourself start empty and are never touched by this script.
 */
import "./load-env";
import { buildDemoGoals, buildDemoTransfers, buildSeed, DEMO_BUDGETS } from "../src/lib/data";
import { createDefaultCategories } from "../src/server/categories";
import { createDefaultAccounts, createTransfer, listTransfers } from "../src/server/accounts";
import { createBudget, listBudgets } from "../src/server/budgets";
import { addContribution, createGoal, listGoals } from "../src/server/goals";
import { closeDb, db, transaction } from "../src/server/db";
import { createTransaction } from "../src/server/transactions";
import { hashPassword, newId } from "../src/server/security";

const DEMO = { name: "Linh Nguyen", email: "demo@spendwise.app", password: "Demo1234" };

async function main() {
  const reset = process.argv.includes("--reset");

  let user = await db.get<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower(?)", [DEMO.email]);
  if (user && reset) {
    await db.run("DELETE FROM users WHERE id = ?", [user.id]); // cascades to sessions and transactions
    user = undefined;
  }
  if (!user) {
    const id = newId();
    const hash = await hashPassword(DEMO.password);
    await transaction(async (t) => {
      await t.run("INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)", [id, DEMO.name, DEMO.email, hash, Date.now()]);
      await createDefaultAccounts(id, t);
      await createDefaultCategories(id, t);
    });
    user = { id };
  }
  // Demo bank account: show the "ending 4826" detail from the Accounts design.
  await db.run("UPDATE accounts SET last4 = '4826' WHERE user_id = ? AND id = 'vietcombank' AND last4 IS NULL", [user.id]);

  const has = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?", [user.id]))!;
  if (has.n > 0) {
    console.log(`Demo account already has ${has.n} transactions. Use "npm run db:reset" to start over.`);
  } else {
    const rows = buildSeed(new Date());
    // Insert through the same function the API uses, so line items and receipt details are stored too.
    for (const t of rows) {
      const saved = await createTransaction(
        user.id,
        { type: t.type, title: t.title, note: t.note, amount: t.amount, date: t.date, category: t.category, account: t.account, status: t.status },
        t.details,
      );
      await db.run("UPDATE transactions SET receipt_name = ?, receipt_size = ?, receipt_kind = ?, created_at = ?, updated_at = ? WHERE id = ?", [
        t.receipt?.name ?? null, t.receipt?.size ?? null, t.receipt?.kind ?? null, t.createdAt, t.createdAt, saved.id,
      ]);
    }
    console.log(`Added ${rows.length} sample transactions.`);
  }

  if ((await listTransfers(user.id)).length === 0) {
    const transfers = buildDemoTransfers(new Date());
    for (const t of transfers) await createTransfer(user.id, t);
    console.log(`Added ${transfers.length} sample transfers.`);
  }

  if ((await listBudgets(user.id)).length === 0) {
    for (const b of DEMO_BUDGETS) await createBudget(user.id, b.category, b.limit);
    console.log(`Added ${DEMO_BUDGETS.length} sample budgets.`);
  }

  if ((await listGoals(user.id)).length === 0) {
    const goals = buildDemoGoals(new Date());
    for (const g of goals) {
      const created = await createGoal(user.id, g.name, g.target, g.deadline);
      for (const c of g.contributions) await addContribution(user.id, created.id, c.amount, c.date, "");
    }
    console.log(`Added ${goals.length} sample saving goals.`);
  }

  console.log(`\nDemo login:\n  email:    ${DEMO.email}\n  password: ${DEMO.password}\n`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
