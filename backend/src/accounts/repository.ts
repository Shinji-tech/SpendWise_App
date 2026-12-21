import type { Pool } from "pg";

export type AccountType = "cash" | "wallet" | "bank";

export type Account = {
  id: string;
  name: string;
  type: AccountType;
  currency: "VND";
  openingBalanceMinor: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AccountRepository = {
  listActive(userId: string): Promise<Account[]>;
  findById(userId: string, accountId: string): Promise<Account | null>;
  create(input: {
    userId: string;
    id: string;
    name: string;
    type: AccountType;
    openingBalanceMinor: number;
  }): Promise<Account>;
  update(
    userId: string,
    accountId: string,
    input: {
      name?: string;
      type?: AccountType;
      openingBalanceMinor?: number;
    },
  ): Promise<Account | null>;
  archive(userId: string, accountId: string): Promise<Account | null>;
};

type AccountRow = {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  opening_balance_minor: string;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

const ACCOUNT_COLUMNS = `
  id,
  name,
  type,
  btrim(currency) AS currency,
  opening_balance_minor,
  archived_at,
  created_at,
  updated_at
`;

function toAccount(row: AccountRow): Account {
  const openingBalanceMinor = Number(row.opening_balance_minor);
  if (!Number.isSafeInteger(openingBalanceMinor) || openingBalanceMinor < 0) {
    throw new RangeError("Stored account opening balance is outside the supported integer range.");
  }

  return {
    id: row.id,
    name: row.name,
    type: row.type,
    currency: "VND",
    openingBalanceMinor,
    archivedAt: row.archived_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function createPostgresAccountRepository(pool: Pool): AccountRepository {
  return {
    async listActive(userId) {
      const result = await pool.query<AccountRow>(
        `SELECT ${ACCOUNT_COLUMNS}
         FROM accounts
         WHERE user_id = $1 AND archived_at IS NULL
         ORDER BY created_at, id`,
        [userId],
      );
      return result.rows.map(toAccount);
    },

    async findById(userId, accountId) {
      const result = await pool.query<AccountRow>(
        `SELECT ${ACCOUNT_COLUMNS}
         FROM accounts
         WHERE user_id = $1 AND id = $2`,
        [userId, accountId],
      );
      const account = result.rows[0];
      return account ? toAccount(account) : null;
    },

    async create(input) {
      const result = await pool.query<AccountRow>(
        `INSERT INTO accounts (user_id, id, name, type, currency, opening_balance_minor)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${ACCOUNT_COLUMNS}`,
        [
          input.userId,
          input.id,
          input.name,
          input.type,
          "VND",
          input.openingBalanceMinor,
        ],
      );
      return toAccount(result.rows[0]!);
    },

    async update(userId, accountId, input) {
      const result = await pool.query<AccountRow>(
        `UPDATE accounts
         SET name = CASE WHEN $3::boolean THEN $4::varchar ELSE name END,
             type = CASE WHEN $5::boolean THEN $6::text ELSE type END,
             opening_balance_minor =
               CASE WHEN $7::boolean THEN $8::bigint ELSE opening_balance_minor END,
             updated_at = NOW()
         WHERE user_id = $1 AND id = $2 AND archived_at IS NULL
         RETURNING ${ACCOUNT_COLUMNS}`,
        [
          userId,
          accountId,
          input.name !== undefined,
          input.name ?? null,
          input.type !== undefined,
          input.type ?? null,
          input.openingBalanceMinor !== undefined,
          input.openingBalanceMinor ?? null,
        ],
      );
      const account = result.rows[0];
      return account ? toAccount(account) : null;
    },

    async archive(userId, accountId) {
      const result = await pool.query<AccountRow>(
        `UPDATE accounts
         SET archived_at = COALESCE(archived_at, NOW()),
             updated_at = NOW()
         WHERE user_id = $1 AND id = $2
         RETURNING ${ACCOUNT_COLUMNS}`,
        [userId, accountId],
      );
      const account = result.rows[0];
      return account ? toAccount(account) : null;
    },
  };
}
