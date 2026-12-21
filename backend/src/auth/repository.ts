import { createHash } from "node:crypto";
import type { Pool } from "pg";

export type SafeUser = {
  id: string;
  name: string;
  email: string;
  defaultCurrency: string;
  timezone: string;
  createdAt: string;
};

export type AuthUser = SafeUser & {
  passwordHash: string;
  isActive: boolean;
};

export type AuthRepository = {
  createUser(input: {
    id: string;
    name: string;
    email: string;
    passwordHash: string;
  }): Promise<SafeUser | null>;
  findUserByEmail(email: string): Promise<AuthUser | null>;
  createSession(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<void>;
  findActiveSession(tokenHash: string): Promise<{ id: string; user: SafeUser } | null>;
  revokeSession(tokenHash: string): Promise<void>;
};

type UserRow = {
  id: string;
  name: string;
  email: string;
  default_currency: string;
  timezone: string;
  created_at: Date;
};

type AuthUserRow = UserRow & {
  password_hash: string;
  is_active: boolean;
};

function toSafeUser(row: UserRow): SafeUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    defaultCurrency: row.default_currency,
    timezone: row.timezone,
    createdAt: row.created_at.toISOString(),
  };
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createPostgresAuthRepository(pool: Pool): AuthRepository {
  return {
    async createUser(input) {
      const result = await pool.query<UserRow>(
        `INSERT INTO users (id, name, email, password_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING
         RETURNING id, name, email, default_currency, timezone, created_at`,
        [input.id, input.name, input.email, input.passwordHash],
      );
      const user = result.rows[0];
      return user ? toSafeUser(user) : null;
    },

    async findUserByEmail(email) {
      const result = await pool.query<AuthUserRow>(
        `SELECT id, name, email, password_hash, default_currency, timezone, is_active, created_at
         FROM users
         WHERE email = $1`,
        [email],
      );
      const row = result.rows[0];
      return row
        ? {
            ...toSafeUser(row),
            passwordHash: row.password_hash,
            isActive: row.is_active,
          }
        : null;
    },

    async createSession(input) {
      await pool.query(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [input.id, input.userId, input.tokenHash, input.expiresAt],
      );
    },

    async findActiveSession(tokenHash) {
      const result = await pool.query<UserRow & { session_id: string }>(
        `UPDATE sessions AS s
         SET last_seen_at = NOW()
         FROM users AS u
         WHERE s.token_hash = $1
           AND s.user_id = u.id
           AND s.revoked_at IS NULL
           AND s.expires_at > NOW()
           AND u.is_active = TRUE
         RETURNING s.id AS session_id, u.id, u.name, u.email,
                   u.default_currency, u.timezone, u.created_at`,
        [tokenHash],
      );
      const row = result.rows[0];
      return row ? { id: row.session_id, user: toSafeUser(row) } : null;
    },

    async revokeSession(tokenHash) {
      await pool.query(
        `UPDATE sessions
         SET revoked_at = NOW()
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [tokenHash],
      );
    },
  };
}
