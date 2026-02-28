// =============================================================================
// src/lib/redis.ts — Redisクライアント
//
// 用途別のキー設計:
//   refresh_token:{token}     — リフレッシュトークン（TTL: 7日）
//   rate_limit:login:{ip}     — ログインレートリミットカウンタ（TTL: 15分）
//   rate_limit:api:{ip}       — APIレートリミットカウンタ（TTL: 1分）
//   session:{userId}          — ユーザーセッション情報（TTL: 15分）
//
// PostgreSQLとの役割分担:
//   Redis      — 揮発性データ（トークン・カウンタ・キャッシュ）
//   PostgreSQL — 永続データ（シフト・キャスト・業務データ）
//
// この設計の理由:
//   - トークン検索がO(1)で高速（PostgreSQLのINDEXより速い）
//   - TTLをRedisが自動管理するので期限切れレコードの削除バッチが不要
//   - PostgreSQLへの書き込み負荷を下げる
// =============================================================================

import { createClient } from 'redis'

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379'

export const redis = createClient({ url: REDIS_URL })

redis.on('error', (err) => console.error('[Redis] Error:', err))
redis.on('connect', ()  => console.log('[Redis] Connected'))
redis.on('reconnecting', () => console.warn('[Redis] Reconnecting...'))

// アプリ起動時に接続
export async function connectRedis(): Promise<void> {
  if (!redis.isOpen) {
    await redis.connect()
  }
}

// ── TTL定数 ──────────────────────────────────────────────────────────────────
export const TTL = {
  REFRESH_TOKEN:   60 * 60 * 24 * 7,   // 7日
  ACCESS_TOKEN:    60 * 15,             // 15分
  LOGIN_RATE:      60 * 15,             // 15分
  API_RATE:        60,                  // 1分
  SESSION:         60 * 15,             // 15分
} as const

// ── キー生成ヘルパー ──────────────────────────────────────────────────────────
export const keys = {
  refreshToken: (token: string)  => `refresh_token:${token}`,
  loginRate:    (ip: string)     => `rate_limit:login:${ip}`,
  apiRate:      (ip: string)     => `rate_limit:api:${ip}`,
  session:      (userId: number) => `session:${userId}`,
}

// ── リフレッシュトークン操作 ──────────────────────────────────────────────────
export const refreshTokens = {
  // トークンを保存（ユーザーIDとロール情報をJSONで）
  async set(token: string, payload: { userId: number; storeId: number | null; role: string }): Promise<void> {
    await redis.setEx(
      keys.refreshToken(token),
      TTL.REFRESH_TOKEN,
      JSON.stringify(payload)
    )
  },

  // トークンを取得
  async get(token: string): Promise<{ userId: number; storeId: number | null; role: string } | null> {
    const val = await redis.get(keys.refreshToken(token))
    if (!val) return null
    return JSON.parse(val)
  },

  // トークンを無効化（ログアウト時）
  async revoke(token: string): Promise<void> {
    await redis.del(keys.refreshToken(token))
  },

  // ユーザーの全トークンを無効化（パスワード変更・強制ログアウト時）
  // Redisのパターン検索は本番では避けるべきだが、
  // 規模が小さい間はシンプルさを優先
  async revokeAll(userId: number): Promise<void> {
    // ユーザーIDの逆引きセット
    const userTokensKey = `user_tokens:${userId}`
    const tokens = await redis.sMembers(userTokensKey)
    if (tokens.length) {
      const pipeline = redis.multi()
      tokens.forEach(t => pipeline.del(keys.refreshToken(t)))
      pipeline.del(userTokensKey)
      await pipeline.exec()
    }
  },
}

// ── ログインレートリミット ────────────────────────────────────────────────────
export const loginRateLimit = {
  // 試行回数をインクリメント（初回はTTLも設定）
  async increment(ip: string): Promise<number> {
    const key   = keys.loginRate(ip)
    const count = await redis.incr(key)
    if (count === 1) {
      await redis.expire(key, TTL.LOGIN_RATE)
    }
    return count
  },

  // 残り試行可能回数と残り時間を取得
  async status(ip: string): Promise<{ count: number; ttl: number }> {
    const key   = keys.loginRate(ip)
    const [count, ttl] = await Promise.all([
      redis.get(key),
      redis.ttl(key),
    ])
    return {
      count: count ? Number(count) : 0,
      ttl:   Math.max(ttl, 0),
    }
  },

  // リセット（テスト用・管理者操作用）
  async reset(ip: string): Promise<void> {
    await redis.del(keys.loginRate(ip))
  },
}
