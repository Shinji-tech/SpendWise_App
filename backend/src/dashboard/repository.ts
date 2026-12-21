import type { Pool, PoolClient } from "pg";

export type DashboardOverview = {
  incomeMinor: string;
  expenseMinor: string;
  netMinor: string;
};

export type DashboardTrend = {
  date: string;
  incomeMinor: string;
  expenseMinor: string;
};

export type DashboardExpenseCategory = {
  categoryId: string;
  name: string;
  amountMinor: string;
};

export type DashboardRecentTransaction = {
  id: string;
  accountId: string;
  accountName: string;
  categoryId: string;
  categoryName: string;
  type: "income" | "expense";
  title: string;
  note: string;
  amountMinor: number;
  currency: "VND";
  transactionDate: string;
  status: "confirmed" | "needs_review" | "processing";
  createdAt: string;
};

export type DashboardSummary = {
  currency: "VND";
  overview: DashboardOverview;
  accountBalanceMinor: string;
  trends: DashboardTrend[];
  expenseCategories: DashboardExpenseCategory[];
  recentTransactions: DashboardRecentTransaction[];
};

export type DashboardRepository = {
  getSummary(userId: string, from: string, to: string): Promise<DashboardSummary>;
};

type TotalRow = {
  income_minor: string;
  expense_minor: string;
  net_minor: string;
};

type BalanceRow = {
  account_balance_minor: string;
};

type TrendRow = {
  date: string;
  income_minor: string;
  expense_minor: string;
};

type CategoryRow = {
  category_id: string;
  name: string;
  amount_minor: string;
};

type RecentTransactionRow = {
  id: string;
  account_id: string;
  account_name: string;
  category_id: string;
  category_name: string;
  type: "income" | "expense";
  title: string;
  note: string;
  amount_minor: string;
  transaction_date: string;
  status: "confirmed" | "needs_review" | "processing";
  created_at: Date;
};

async function withReadSnapshot<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transactionStarted = true;
    const result = await operation(client);
    await client.query("COMMIT");
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function toRecentTransaction(row: RecentTransactionRow): DashboardRecentTransaction {
  const amountMinor = Number(row.amount_minor);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new RangeError("Stored transaction amount is outside the supported integer range.");
  }
  return {
    id: row.id,
    accountId: row.account_id,
    accountName: row.account_name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    type: row.type,
    title: row.title,
    note: row.note,
    amountMinor,
    currency: "VND",
    transactionDate: row.transaction_date,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

export function createPostgresDashboardRepository(pool: Pool): DashboardRepository {
  return {
    async getSummary(userId, from, to) {
      return withReadSnapshot(pool, async (client) => {
        const range = [userId, from, to];
        const overviewResult = await client.query<TotalRow>(
          `SELECT
             COALESCE(SUM(amount_minor) FILTER (WHERE type = 'income'), 0)::text AS income_minor,
             COALESCE(SUM(amount_minor) FILTER (WHERE type = 'expense'), 0)::text AS expense_minor,
             (
               COALESCE(SUM(amount_minor) FILTER (WHERE type = 'income'), 0) -
               COALESCE(SUM(amount_minor) FILTER (WHERE type = 'expense'), 0)
             )::text AS net_minor
           FROM transactions
           WHERE user_id = $1
             AND deleted_at IS NULL
             AND status = 'confirmed'
             AND transaction_date >= $2::date
             AND transaction_date <= $3::date`,
          range,
        );

        const balanceResult = await client.query<BalanceRow>(
          `SELECT COALESCE(
             SUM(
               a.opening_balance_minor +
               COALESCE(tx.income_minor, 0) -
               COALESCE(tx.expense_minor, 0)
             ),
             0
           )::text AS account_balance_minor
           FROM accounts AS a
           LEFT JOIN (
             SELECT
               account_id,
               SUM(amount_minor) FILTER (WHERE type = 'income') AS income_minor,
               SUM(amount_minor) FILTER (WHERE type = 'expense') AS expense_minor
             FROM transactions
             WHERE user_id = $1
               AND deleted_at IS NULL
               AND status = 'confirmed'
             GROUP BY account_id
           ) AS tx ON tx.account_id = a.id
           WHERE a.user_id = $1
             AND a.archived_at IS NULL`,
          [userId],
        );

        const trendResult = await client.query<TrendRow>(
          `SELECT
             transaction_date::text AS date,
             COALESCE(SUM(amount_minor) FILTER (WHERE type = 'income'), 0)::text AS income_minor,
             COALESCE(SUM(amount_minor) FILTER (WHERE type = 'expense'), 0)::text AS expense_minor
           FROM transactions
           WHERE user_id = $1
             AND deleted_at IS NULL
             AND status = 'confirmed'
             AND transaction_date >= $2::date
             AND transaction_date <= $3::date
           GROUP BY transaction_date
           ORDER BY transaction_date`,
          range,
        );

        const categoryResult = await client.query<CategoryRow>(
          `SELECT
             c.id AS category_id,
             c.name,
             SUM(t.amount_minor)::text AS amount_minor
           FROM transactions AS t
           JOIN categories AS c ON c.id = t.category_id
           WHERE t.user_id = $1
             AND t.deleted_at IS NULL
             AND t.status = 'confirmed'
             AND t.type = 'expense'
             AND t.transaction_date >= $2::date
             AND t.transaction_date <= $3::date
           GROUP BY c.id, c.name, c.sort_order
           ORDER BY SUM(t.amount_minor) DESC, c.sort_order, c.id`,
          range,
        );

        const recentResult = await client.query<RecentTransactionRow>(
          `SELECT
             t.id,
             t.account_id,
             a.name AS account_name,
             t.category_id,
             c.name AS category_name,
             t.type,
             t.title,
             t.note,
             t.amount_minor,
             t.transaction_date::text AS transaction_date,
             t.status,
             t.created_at
           FROM transactions AS t
           JOIN accounts AS a
             ON a.user_id = t.user_id AND a.id = t.account_id
           JOIN categories AS c ON c.id = t.category_id
           WHERE t.user_id = $1
             AND t.deleted_at IS NULL
             AND t.transaction_date >= $2::date
             AND t.transaction_date <= $3::date
           ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
           LIMIT 10`,
          range,
        );

        const overview = overviewResult.rows[0]!;
        return {
          currency: "VND",
          overview: {
            incomeMinor: overview.income_minor,
            expenseMinor: overview.expense_minor,
            netMinor: overview.net_minor,
          },
          accountBalanceMinor: balanceResult.rows[0]?.account_balance_minor ?? "0",
          trends: trendResult.rows.map((row) => ({
            date: row.date,
            incomeMinor: row.income_minor,
            expenseMinor: row.expense_minor,
          })),
          expenseCategories: categoryResult.rows.map((row) => ({
            categoryId: row.category_id,
            name: row.name,
            amountMinor: row.amount_minor,
          })),
          recentTransactions: recentResult.rows.map(toRecentTransaction),
        };
      });
    },
  };
}
