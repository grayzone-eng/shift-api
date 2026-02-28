// =============================================================================
// src/db/client.ts — PostgreSQL接続クライアント
// =============================================================================

import pg from 'pg'

const { Pool } = pg

export const pool = new Pool({
  host:     process.env.POSTGRES_HOST     ?? 'localhost',
  port:     Number(process.env.POSTGRES_PORT ?? 5432),
  user:     process.env.POSTGRES_USER     ?? 'wpuser',
  password: process.env.POSTGRES_PASSWORD,
  database: process.env.POSTGRES_DB       ?? 'wordpress',
  max:      10,
  idleTimeoutMillis: 30000,
})

// クエリヘルパー（型安全）
export async function query<T extends pg.QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<pg.QueryResult<T>> {
  const start = Date.now()
  const res   = await pool.query<T>(text, params)
  const duration = Date.now() - start

  // スロークエリログ（500ms以上）
  if (duration > 500) {
    console.warn(`[SLOW QUERY] ${duration}ms — ${text.slice(0, 80)}`)
  }

  return res
}
