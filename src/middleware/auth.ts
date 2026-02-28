// =============================================================================
// src/middleware/auth.ts — JWT認証ミドルウェア
//
// ロール設計:
//   admin  — 全操作可（全店舗のシフト参照・承認・拒否）
//   manager — 担当店舗のシフトのみ操作可
//   cast   — 自分のシフト参照・申請のみ可
// =============================================================================

import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'

const JWT_SECRET         = process.env.JWT_SECRET ?? 'CHANGE_THIS_IN_PRODUCTION'
const JWT_EXPIRES_IN     = '15m'   // アクセストークン有効期限
const REFRESH_EXPIRES_IN = '7d'    // リフレッシュトークン有効期限

export type Role = 'admin' | 'manager' | 'cast'

export interface JWTPayload {
  userId:  number
  storeId: number | null
  role:    Role
}

// Express Requestにuserを追加
declare global {
  namespace Express {
    interface Request {
      user?: JWTPayload
    }
  }
}

// ── トークン生成 ───────────────────────────────────────────────────────────────
export function signAccessToken(payload: JWTPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN })
}

export function signRefreshToken(payload: JWTPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: REFRESH_EXPIRES_IN })
}

// ── 認証ミドルウェア ───────────────────────────────────────────────────────────
export function authenticate(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: '認証が必要です' })
  }

  const token = authHeader.slice(7)

  try {
    const payload = jwt.verify(token, JWT_SECRET) as JWTPayload
    req.user = payload
    next()
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      return res.status(401).json({ error: 'トークンの有効期限が切れています', code: 'TOKEN_EXPIRED' })
    }
    return res.status(401).json({ error: '無効なトークンです' })
  }
}

// ── ロール認可ミドルウェア ─────────────────────────────────────────────────────
export function authorize(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: '認証が必要です' })
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'この操作を行う権限がありません' })
    }
    next()
  }
}

// ── 店舗アクセス制御 ───────────────────────────────────────────────────────────
// manager は自分の店舗のみアクセス可、admin は全店舗可
export function authorizeStore(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ error: '認証が必要です' })
  }

  const requestedStoreId = Number(req.params.storeId ?? req.body.storeId)

  if (req.user.role === 'admin') {
    return next()
  }

  if (req.user.storeId !== requestedStoreId) {
    return res.status(403).json({ error: '他店舗のデータにはアクセスできません' })
  }

  next()
}
