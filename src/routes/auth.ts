// =============================================================================
// src/routes/auth.ts — 認証ルート（Redis統合済み）
//
// 変更点（PostgreSQL → Redis）:
//   Before: リフレッシュトークンをapp.refresh_tokensテーブルに保存
//           → 検索のたびにINDEXを使ったSELECTが発生
//           → 期限切れレコードの削除バッチが必要
//
//   After:  リフレッシュトークンをRedisに保存（TTL自動管理）
//           → O(1)のKVSルックアップで高速
//           → TTL期限切れをRedisが自動で処理
//           → PostgreSQLへの書き込み負荷を削減
//
//   ログイン記録・ユーザー情報はPostgreSQLに残す（永続データ）
// =============================================================================

import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { query } from '../db/client.js'
import { signAccessToken, signRefreshToken, JWTPayload, Role } from '../middleware/auth.js'
import { refreshTokens, loginRateLimit } from '../lib/redis.js'

const router  = Router()
const MAX_LOGIN_ATTEMPTS = 10  // 15分間に10回まで

const LoginSchema = z.object({
  email:    z.string().email(),
  password: z.string().min(8),
})

// ── POST /auth/login ──────────────────────────────────────────────────────────
router.post('/login', async (req, res) => {

  // ── Redisによるレートリミット ──────────────────────────────────────────────
  // express-rate-limitのメモリ管理をRedisに移行
  // 複数プロセス・複数サーバで共有できるようになる
  const ip    = req.ip ?? 'unknown'
  const count = await loginRateLimit.increment(ip)

  if (count > MAX_LOGIN_ATTEMPTS) {
    const { ttl } = await loginRateLimit.status(ip)
    return res.status(429).json({
      error: `ログイン試行回数が多すぎます。${Math.ceil(ttl / 60)}分後に再試行してください。`,
      retryAfter: ttl,
    })
  }

  // ── バリデーション ─────────────────────────────────────────────────────────
  const parsed = LoginSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: 'メールアドレスまたはパスワードの形式が正しくありません' })
  }

  const { email, password } = parsed.data

  try {
    const result = await query<{
      id: number; email: string; password_hash: string
      role: Role; store_id: number | null
    }>(
      'SELECT id, email, password_hash, role, store_id FROM app.users WHERE email = $1 AND is_active = true',
      [email]
    )

    const user = result.rows[0]

    // タイミング攻撃対策: ユーザー不在時もbcrypt.compareを実行して応答時間を均一化
    const dummyHash = '$2b$10$dummyhashfortimingnormalization000000000000000000000000'
    const passwordMatch = user
      ? await bcrypt.compare(password, user.password_hash)
      : await bcrypt.compare(password, dummyHash).then(() => false)

    if (!user || !passwordMatch) {
      return res.status(401).json({ error: 'メールアドレスまたはパスワードが正しくありません' })
    }

    const payload: JWTPayload = {
      userId:  user.id,
      storeId: user.store_id,
      role:    user.role,
    }

    const accessToken  = signAccessToken(payload)
    const refreshToken = signRefreshToken(payload)

    // ── リフレッシュトークンをRedisに保存（変更箇所） ─────────────────────────
    // Before: INSERT INTO app.refresh_tokens ...
    // After:  redis.setEx(`refresh_token:${token}`, 7日, JSON)
    await refreshTokens.set(refreshToken, {
      userId:  user.id,
      storeId: user.store_id,
      role:    user.role,
    })

    // ログイン成功時にレートリミットをリセット
    await loginRateLimit.reset(ip)

    // ログイン記録はPostgreSQLに残す（監査ログは永続化が必要）
    await query(
      'INSERT INTO app.login_logs (user_id, ip_address, user_agent) VALUES ($1, $2, $3)',
      [user.id, ip, req.headers['user-agent'] ?? '']
    )

    return res.json({
      accessToken,
      refreshToken,
      user: { id: user.id, email: user.email, role: user.role, storeId: user.store_id },
    })

  } catch (err) {
    console.error('Login error:', err)
    return res.status(500).json({ error: 'サーバーエラーが発生しました' })
  }
})

// ── POST /auth/refresh ────────────────────────────────────────────────────────
router.post('/refresh', async (req, res) => {
  const { refreshToken } = req.body
  if (!refreshToken) {
    return res.status(400).json({ error: 'リフレッシュトークンが必要です' })
  }

  try {
    // ── RedisでO(1)ルックアップ（変更箇所） ───────────────────────────────────
    // Before: SELECT ... FROM app.refresh_tokens WHERE token = $1
    // After:  redis.get(`refresh_token:${token}`)
    const tokenData = await refreshTokens.get(refreshToken)

    if (!tokenData) {
      return res.status(401).json({ error: '無効または期限切れのリフレッシュトークンです' })
    }

    // ユーザーが有効か確認（アカウント停止対応）
    const userResult = await query<{ id: number; role: Role; store_id: number | null }>(
      'SELECT id, role, store_id FROM app.users WHERE id = $1 AND is_active = true',
      [tokenData.userId]
    )

    const user = userResult.rows[0]
    if (!user) return res.status(401).json({ error: 'ユーザーが見つかりません' })

    const newAccessToken = signAccessToken({
      userId:  user.id,
      storeId: user.store_id,
      role:    user.role,
    })

    return res.json({ accessToken: newAccessToken })

  } catch {
    return res.status(500).json({ error: 'サーバーエラーが発生しました' })
  }
})

// ── POST /auth/logout ─────────────────────────────────────────────────────────
router.post('/logout', async (req, res) => {
  const { refreshToken } = req.body

  if (refreshToken) {
    // ── RedisからDEL（変更箇所） ──────────────────────────────────────────────
    // Before: UPDATE app.refresh_tokens SET revoked_at = NOW() ...
    // After:  redis.del(`refresh_token:${token}`)
    await refreshTokens.revoke(refreshToken).catch(() => {})
  }

  return res.json({ message: 'ログアウトしました' })
})

export default router
