// =============================================================================
// src/tests/auth.test.ts — 認証ミドルウェアのユニットテスト
//
// テスト設計方針:
//   - 外部依存（DB・Redis）はすべてモックに差し替える
//   - 境界値・異常系を重点的にカバー（正常系だけのテストは意味が薄い）
//   - テスト名は「何をすると何が起きるか」を日本語で明記
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { authenticate, authorize, authorizeStore } from '../middleware/auth.js'

// ── モックの設定 ──────────────────────────────────────────────────────────────
const TEST_SECRET = 'test-secret-key'
vi.stubEnv('JWT_SECRET', TEST_SECRET)

// モック用のRequest/Response/Nextを生成するヘルパー
function mockReq(overrides: Partial<Request> = {}): Request {
  return {
    headers: {},
    params:  {},
    body:    {},
    user:    undefined,
    ip:      '127.0.0.1',
    ...overrides,
  } as unknown as Request
}

function mockRes(): { res: Response; status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> } {
  const json   = vi.fn().mockReturnThis()
  const status = vi.fn().mockReturnValue({ json })
  const res    = { status, json } as unknown as Response
  return { res, status, json }
}

const next: NextFunction = vi.fn()

// ── authenticate ──────────────────────────────────────────────────────────────
describe('authenticate', () => {

  beforeEach(() => vi.clearAllMocks())

  it('有効なBearerトークンで認証が通り、req.userが設定される', () => {
    const payload = { userId: 1, storeId: 1, role: 'manager' }
    const token   = jwt.sign(payload, TEST_SECRET, { expiresIn: '15m' })
    const req     = mockReq({ headers: { authorization: `Bearer ${token}` } })
    const { res } = mockRes()

    authenticate(req, res, next)

    expect(next).toHaveBeenCalledOnce()
    expect(req.user).toMatchObject(payload)
  })

  it('Authorizationヘッダーがない場合は401を返す', () => {
    const req     = mockReq()
    const { res, status, json } = mockRes()

    authenticate(req, res, next)

    expect(status).toHaveBeenCalledWith(401)
    expect(json).toHaveBeenCalledWith({ error: '認証が必要です' })
    expect(next).not.toHaveBeenCalled()
  })

  it('BearerプレフィックスなしのトークンはすべてBearerで始まらないので401', () => {
    const token = jwt.sign({ userId: 1, storeId: 1, role: 'admin' }, TEST_SECRET)
    const req   = mockReq({ headers: { authorization: token } })  // Bearerなし
    const { res, status } = mockRes()

    authenticate(req, res, next)

    expect(status).toHaveBeenCalledWith(401)
  })

  it('期限切れトークンはTOKEN_EXPIREDコードつきの401を返す', () => {
    const token = jwt.sign(
      { userId: 1, storeId: 1, role: 'cast' },
      TEST_SECRET,
      { expiresIn: -1 }  // 即座に期限切れ
    )
    const req = mockReq({ headers: { authorization: `Bearer ${token}` } })
    const { res, status, json } = mockRes()

    authenticate(req, res, next)

    expect(status).toHaveBeenCalledWith(401)
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'TOKEN_EXPIRED' })
    )
  })

  it('署名が異なるトークンは401を返す', () => {
    const token = jwt.sign({ userId: 1, storeId: 1, role: 'admin' }, 'wrong-secret')
    const req   = mockReq({ headers: { authorization: `Bearer ${token}` } })
    const { res, status } = mockRes()

    authenticate(req, res, next)

    expect(status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('完全に壊れた文字列トークンは401を返す', () => {
    const req = mockReq({ headers: { authorization: 'Bearer not.a.valid.jwt.token' } })
    const { res, status } = mockRes()

    authenticate(req, res, next)

    expect(status).toHaveBeenCalledWith(401)
  })
})

// ── authorize ─────────────────────────────────────────────────────────────────
describe('authorize', () => {

  beforeEach(() => vi.clearAllMocks())

  it('許可されたロールのユーザーはnextが呼ばれる', () => {
    const req = mockReq()
    req.user  = { userId: 1, storeId: 1, role: 'admin' }
    const { res } = mockRes()

    authorize('admin', 'manager')(req, res, next)

    expect(next).toHaveBeenCalledOnce()
  })

  it('許可されていないロールは403を返す', () => {
    const req = mockReq()
    req.user  = { userId: 2, storeId: 1, role: 'cast' }
    const { res, status, json } = mockRes()

    authorize('admin', 'manager')(req, res, next)

    expect(status).toHaveBeenCalledWith(403)
    expect(json).toHaveBeenCalledWith({ error: 'この操作を行う権限がありません' })
    expect(next).not.toHaveBeenCalled()
  })

  it('req.userがない場合は401を返す', () => {
    const req = mockReq()  // user未設定
    const { res, status } = mockRes()

    authorize('admin')(req, res, next)

    expect(status).toHaveBeenCalledWith(401)
  })

  it('単一ロールの指定でも動作する', () => {
    const req = mockReq()
    req.user  = { userId: 3, storeId: 2, role: 'manager' }
    const { res } = mockRes()

    authorize('manager')(req, res, next)

    expect(next).toHaveBeenCalledOnce()
  })
})

// ── authorizeStore ────────────────────────────────────────────────────────────
describe('authorizeStore', () => {

  beforeEach(() => vi.clearAllMocks())

  it('adminは任意の店舗IDにアクセスできる', () => {
    const req    = mockReq({ params: { storeId: '99' } })
    req.user     = { userId: 1, storeId: 1, role: 'admin' }
    const { res } = mockRes()

    authorizeStore(req, res, next)

    expect(next).toHaveBeenCalledOnce()
  })

  it('managerは自分のstoreIdにアクセスできる', () => {
    const req = mockReq({ params: { storeId: '3' } })
    req.user  = { userId: 5, storeId: 3, role: 'manager' }
    const { res } = mockRes()

    authorizeStore(req, res, next)

    expect(next).toHaveBeenCalledOnce()
  })

  it('managerは他店舗のstoreIdに403を返す', () => {
    const req = mockReq({ params: { storeId: '5' } })
    req.user  = { userId: 5, storeId: 3, role: 'manager' }  // 店舗3のmanager
    const { res, status, json } = mockRes()

    authorizeStore(req, res, next)

    expect(status).toHaveBeenCalledWith(403)
    expect(json).toHaveBeenCalledWith({ error: '他店舗のデータにはアクセスできません' })
    expect(next).not.toHaveBeenCalled()
  })

  it('req.userがない場合は401を返す', () => {
    const req = mockReq({ params: { storeId: '1' } })
    const { res, status } = mockRes()

    authorizeStore(req, res, next)

    expect(status).toHaveBeenCalledWith(401)
  })
})
