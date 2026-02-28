// =============================================================================
// src/db/migrate.ts — DBマイグレーション
// app.usersテーブル・リフレッシュトークンテーブルを追加
// =============================================================================

import 'dotenv/config'
import { pool } from './client.js'

async function migrate() {
  const client = await pool.connect()

  try {
    await client.query('BEGIN')

    // ── usersテーブル ──────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS app.users (
        id            SERIAL PRIMARY KEY,
        email         VARCHAR(255) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        role          VARCHAR(20)  NOT NULL DEFAULT 'cast'
                      CHECK (role IN ('admin', 'manager', 'cast')),
        store_id      INTEGER      REFERENCES app.stores(id),
        is_active     BOOLEAN      NOT NULL DEFAULT true,
        created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
        updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      )
    `)

    // ── storesテーブル（なければ作成） ──────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS app.stores (
        id         SERIAL PRIMARY KEY,
        name       VARCHAR(100) NOT NULL,
        genre      VARCHAR(50),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)

    // ── castsテーブルにuser_id追加 ─────────────────────────────────────────────
    await client.query(`
      ALTER TABLE app.casts
      ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES app.users(id)
    `)

    // ── shiftsテーブルに承認カラム追加 ────────────────────────────────────────
    await client.query(`
      ALTER TABLE app.shifts
      ADD COLUMN IF NOT EXISTS request_reason VARCHAR(200),
      ADD COLUMN IF NOT EXISTS approved_by    INTEGER REFERENCES app.users(id),
      ADD COLUMN IF NOT EXISTS approved_at    TIMESTAMPTZ
    `)

    // ── リフレッシュトークンテーブル ──────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS app.refresh_tokens (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER     NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
        token      TEXT        NOT NULL UNIQUE,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token
      ON app.refresh_tokens(token) WHERE revoked_at IS NULL
    `)

    // ── ログインログテーブル ───────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS app.login_logs (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER     NOT NULL REFERENCES app.users(id),
        ip_address VARCHAR(50),
        user_agent TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)

    await client.query('COMMIT')
    console.log('✓ マイグレーション完了')
  } catch (err) {
    await client.query('ROLLBACK')
    console.error('✗ マイグレーション失敗:', err)
    throw err
  } finally {
    client.release()
    await pool.end()
  }
}

migrate()
