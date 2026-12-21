import type { Pool, PoolClient } from "pg";

export type TransactionType = "income" | "expense";
export type TransactionStatus = "confirmed" | "needs_review" | "processing";

export type Transaction = {
  id: string;
  accountId: string;
  categoryId: string;
  type: TransactionType;
  title: string;
  note: string;
  amountMinor: number;
  currency: "VND";
  transactionDate: string;
  status: TransactionStatus;
  createdAt: string;
  updatedAt: string;
};

export type TransactionFilters = {
  page: number;
  limit: number;
  type?: TransactionType;
  accountId?: string;
  categoryId?: string;
  from?: string;
  to?: string;
};

export type TransactionPage = {
  transactions: Transaction[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type CreateTransactionInput = {
  id: string;
  accountId: string;
  categoryId: string;
  type: TransactionType;
  title: string;
  note: string;
  amountMinor: number;
  transactionDate: string;
};

export type UpdateTransactionInput = Partial<
  Omit<CreateTransactionInput, "id">
>;

export type TransactionRepository = {
  list(userId: string, filters: TransactionFilters): Promise<TransactionPage>;
  findById(userId: string, transactionId: string): Promise<Transaction | null>;
  create(userId: string, input: CreateTransactionInput): Promise<Transaction>;
  update(
    userId: string,
    transactionId: string,
    input: UpdateTransactionInput,
  ): Promise<Transaction | null>;
  delete(userId: string, transactionId: string): Promise<boolean>;
};

export class InvalidAccountReferenceError extends Error {
  constructor() {
    super("The account is invalid or inactive.");
    this.name = "InvalidAccountReferenceError";
  }
}

export class InvalidCategoryReferenceError extends Error {
  constructor() {
    super("The category is invalid, inactive, or incompatible with the transaction type.");
    this.name = "InvalidCategoryReferenceError";
  }
}

type TransactionRow = {
  id: string;
  account_id: string;
  category_id: string;
  type: TransactionType;
  title: string;
  note: string;
  amount_minor: string;
  currency: string;
  transaction_date: string;
  status: TransactionStatus;
  created_at: Date;
  updated_at: Date;
};

const TRANSACTION_COLUMNS = `
  id,
  account_id,
  category_id,
  type,
  title,
  note,
  amount_minor,
  btrim(currency) AS currency,
  transaction_date,
  status,
  created_at,
  updated_at
`;

function toTransaction(row: TransactionRow): Transaction {
  const amountMinor = Number(row.amount_minor);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new RangeError("Stored transaction amount is outside the supported integer range.");
  }

  return {
    id: row.id,
    accountId: row.account_id,
    categoryId: row.category_id,
    type: row.type,
    title: row.title,
    note: row.note,
    amountMinor,
    currency: "VND",
    transactionDate: row.transaction_date,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function withTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
  readOnly = false,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(
      readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
    );
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function assertActiveOwnedAccount(
  client: PoolClient,
  userId: string,
  accountId: string,
): Promise<void> {
  const result = await client.query(
    `SELECT 1
     FROM accounts
     WHERE user_id = $1 AND id = $2 AND archived_at IS NULL
     FOR UPDATE`,
    [userId, accountId],
  );
  if (result.rowCount !== 1) throw new InvalidAccountReferenceError();
}

async function assertActiveCategory(
  client: PoolClient,
  categoryId: string,
  type: TransactionType,
): Promise<void> {
  const result = await client.query<{ kind: TransactionType }>(
    `SELECT kind
     FROM categories
     WHERE id = $1 AND is_active = TRUE
     FOR SHARE`,
    [categoryId],
  );
  if (result.rows[0]?.kind !== type) {
    throw new InvalidCategoryReferenceError();
  }
}

export function createPostgresTransactionRepository(
  pool: Pool,
): TransactionRepository {
  return {
    async list(userId, filters) {
      return withTransaction(
        pool,
        async (client) => {
          const conditions = ["user_id = $1", "deleted_at IS NULL"];
          const values: (string | number)[] = [userId];
          const addFilter = (condition: (placeholder: string) => string, value: string) => {
            values.push(value);
            conditions.push(condition(`$${values.length}`));
          };

          if (filters.type) addFilter((placeholder) => `type = ${placeholder}`, filters.type);
          if (filters.accountId) {
            addFilter((placeholder) => `account_id = ${placeholder}`, filters.accountId);
          }
          if (filters.categoryId) {
            addFilter((placeholder) => `category_id = ${placeholder}`, filters.categoryId);
          }
          if (filters.from) {
            addFilter(
              (placeholder) => `transaction_date >= ${placeholder}::date`,
              filters.from,
            );
          }
          if (filters.to) {
            addFilter(
              (placeholder) => `transaction_date <= ${placeholder}::date`,
              filters.to,
            );
          }

          const whereClause = conditions.join(" AND ");
          const count = await client.query<{ total: string }>(
            `SELECT count(*)::text AS total FROM transactions WHERE ${whereClause}`,
            values,
          );
          const total = Number(count.rows[0]?.total ?? "0");
          if (!Number.isSafeInteger(total) || total < 0) {
            throw new RangeError("Transaction count is outside the supported integer range.");
          }

          const offset = (filters.page - 1) * filters.limit;
          const resultValues = [...values, filters.limit, offset];
          const rows = await client.query<TransactionRow>(
            `SELECT ${TRANSACTION_COLUMNS}
             FROM transactions
             WHERE ${whereClause}
             ORDER BY transaction_date DESC, created_at DESC, id DESC
             LIMIT $${resultValues.length - 1}
             OFFSET $${resultValues.length}`,
            resultValues,
          );
          return {
            transactions: rows.rows.map(toTransaction),
            page: filters.page,
            limit: filters.limit,
            total,
            totalPages: Math.ceil(total / filters.limit),
          };
        },
        true,
      );
    },

    async findById(userId, transactionId) {
      const result = await pool.query<TransactionRow>(
        `SELECT ${TRANSACTION_COLUMNS}
         FROM transactions
         WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`,
        [userId, transactionId],
      );
      const row = result.rows[0];
      return row ? toTransaction(row) : null;
    },

    async create(userId, input) {
      return withTransaction(pool, async (client) => {
        await assertActiveOwnedAccount(client, userId, input.accountId);
        await assertActiveCategory(client, input.categoryId, input.type);
        const result = await client.query<TransactionRow>(
          `INSERT INTO transactions
             (user_id, id, account_id, type, title, note, amount_minor,
              currency, transaction_date, category_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'VND', $8, $9)
           RETURNING ${TRANSACTION_COLUMNS}`,
          [
            userId,
            input.id,
            input.accountId,
            input.type,
            input.title,
            input.note,
            input.amountMinor,
            input.transactionDate,
            input.categoryId,
          ],
        );
        return toTransaction(result.rows[0]!);
      });
    },

    async update(userId, transactionId, input) {
      return withTransaction(pool, async (client) => {
        const currentResult = await client.query<TransactionRow>(
          `SELECT ${TRANSACTION_COLUMNS}
           FROM transactions
           WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL
           FOR UPDATE`,
          [userId, transactionId],
        );
        const current = currentResult.rows[0];
        if (!current) return null;

        const accountId = input.accountId ?? current.account_id;
        const categoryId = input.categoryId ?? current.category_id;
        const type = input.type ?? current.type;

        if (input.accountId !== undefined) {
          await assertActiveOwnedAccount(client, userId, accountId);
        }
        if (input.categoryId !== undefined || input.type !== undefined) {
          await assertActiveCategory(client, categoryId, type);
        }

        const result = await client.query<TransactionRow>(
          `UPDATE transactions
           SET account_id = $3,
               type = $4,
               title = $5,
               note = $6,
               amount_minor = $7,
               transaction_date = $8,
               category_id = $9,
               updated_at = NOW()
           WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL
           RETURNING ${TRANSACTION_COLUMNS}`,
          [
            userId,
            transactionId,
            accountId,
            type,
            input.title ?? current.title,
            input.note ?? current.note,
            input.amountMinor ?? current.amount_minor,
            input.transactionDate ?? current.transaction_date,
            categoryId,
          ],
        );
        const updated = result.rows[0];
        return updated ? toTransaction(updated) : null;
      });
    },

    async delete(userId, transactionId) {
      const result = await pool.query(
        `UPDATE transactions
         SET deleted_at = NOW(), updated_at = NOW()
         WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL
         RETURNING id`,
        [userId, transactionId],
      );
      if (result.rowCount === 1) return true;

      const existing = await pool.query(
        `SELECT 1
         FROM transactions
         WHERE user_id = $1 AND id = $2 AND deleted_at IS NOT NULL`,
        [userId, transactionId],
      );
      return existing.rowCount === 1;
    },
  };
}
