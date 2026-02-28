// =============================================================================
// src/tests/shifts.test.ts — シフトAPIエンドポイントの統合テスト
//
// supertest でHTTPリクエストレベルのテストを行う
// DB・Redisはモック化して外部依存を排除
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import express from 'express'
import shiftsRouter from '../routes/shifts.js'

// ── モック ────────────────────────────────────────────────────────────────────
vi.mock('../db/client.js', () => ({
  query: vi.fn(),
}))

vi.mock('../lib/redis.js', () => ({
  connectRedis:  vi.fn(),
  refreshTokens: { set: vi.fn(), get: vi.fn(), revoke: vi.fn() },
  loginRateLimit: { increment: vi.fn().mockResolvedValue(1), reset: vi.fn(), status: vi.fn() },
  redis: { on: vi.fn() },
}))

import { query } from '../db/client.js'
const mockQuery = vi.mocked(query)

// テスト用Expressアプリ
const app = express()
app.use(express.json())
app.use('/shifts', shiftsRouter)

// ── トークン生成ヘルパー ──────────────────────────────────────────────────────
const TEST_SECRET = 'test-secret'
vi.stubEnv('JWT_SECRET', TEST_SECRET)

function makeToken(role: string, storeId: number | null = 1, userId = 1) {
  return jwt.sign({ userId, storeId, role }, TEST_SECRET, { expiresIn: '15m' })
}

// ── GET /shifts ───────────────────────────────────────────────────────────────
describe('GET /shifts', () => {

  beforeEach(() => vi.clearAllMocks())

  it('認証なしは401を返す', async () => {
    const res = await request(app).get('/shifts')
    expect(res.status).toBe(401)
  })

  it('adminは全店舗のシフトを取得できる', async () => {
    const mockShifts = [
      { id: 1, cast_name: 'さくら', store_id: 1, shift_date: '2025-08-14', status: 'confirmed' },
      { id: 2, cast_name: 'あかね', store_id: 2, shift_date: '2025-08-14', status: 'pending' },
    ]
    mockQuery.mockResolvedValueOnce({ rows: mockShifts } as any)

    const res = await request(app)
      .get('/shifts')
      .set('Authorization', `Bearer ${makeToken('admin', null)}`)

    expect(res.status).toBe(200)
    expect(res.body).toHaveLength(2)
  })

  it('managerは自分の店舗のシフトのみ取得できる（storeIdがトークンから自動設定）', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] } as any)

    await request(app)
      .get('/shifts')
      .set('Authorization', `Bearer ${makeToken('manager', 3)}`)

    // SQLにstoreId=3が含まれていることを確認
    const calledSql = mockQuery.mock.calls[0][0] as string
    const calledParams = mockQuery.mock.calls[0][1] as any[]
    expect(calledParams).toContain(3)
  })
})

// ── POST /shifts ──────────────────────────────────────────────────────────────
describe('POST /shifts', () => {

  beforeEach(() => vi.clearAllMocks())

  it('castロールは403を返す（シフト追加権限なし）', async () => {
    const res = await request(app)
      .post('/shifts')
      .set('Authorization', `Bearer ${makeToken('cast')}`)
      .send({ castId: 1, storeId: 1, shiftDate: '2025-08-20', startTime: '19:00', endTime: '24:00' })

    expect(res.status).toBe(403)
  })

  it('managerが他店舗にシフトを追加しようとすると403', async () => {
    const res = await request(app)
      .post('/shifts')
      .set('Authorization', `Bearer ${makeToken('manager', 1)}`)  // 店舗1のmanager
      .send({ castId: 5, storeId: 9, shiftDate: '2025-08-20', startTime: '19:00', endTime: '24:00' })

    expect(res.status).toBe(403)
  })

  it('adminは任意の店舗にシフトを追加できる', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 10, status: 'confirmed' }] } as any)

    const res = await request(app)
      .post('/shifts')
      .set('Authorization', `Bearer ${makeToken('admin', null)}`)
      .send({ castId: 1, storeId: 5, shiftDate: '2025-08-20', startTime: '19:00', endTime: '24:00' })

    expect(res.status).toBe(201)
  })

  it('バリデーションエラー: 不正な日付形式は400', async () => {
    const res = await request(app)
      .post('/shifts')
      .set('Authorization', `Bearer ${makeToken('admin', null)}`)
      .send({ castId: 1, storeId: 1, shiftDate: '20250820', startTime: '19:00', endTime: '24:00' })

    expect(res.status).toBe(400)
  })

  it('同日に既存シフトがある場合は409', async () => {
    const pgError = Object.assign(new Error('unique violation'), { code: '23505' })
    mockQuery.mockRejectedValueOnce(pgError)

    const res = await request(app)
      .post('/shifts')
      .set('Authorization', `Bearer ${makeToken('admin', null)}`)
      .send({ castId: 1, storeId: 1, shiftDate: '2025-08-14', startTime: '19:00', endTime: '24:00' })

    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/既にシフトが登録/)
  })
})

// ── PUT /shifts/:id/approve ───────────────────────────────────────────────────
describe('PUT /shifts/:id/approve', () => {

  beforeEach(() => vi.clearAllMocks())

  it('castロールは403を返す（承認権限なし）', async () => {
    const res = await request(app)
      .put('/shifts/1/approve')
      .set('Authorization', `Bearer ${makeToken('cast')}`)

    expect(res.status).toBe(403)
  })

  it('managerは承認できる', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1, status: 'confirmed' }] } as any)

    const res = await request(app)
      .put('/shifts/1/approve')
      .set('Authorization', `Bearer ${makeToken('manager', 1)}`)

    expect(res.status).toBe(200)
  })

  it('存在しないシフトまたはpending以外は404', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] } as any)  // 0件

    const res = await request(app)
      .put('/shifts/999/approve')
      .set('Authorization', `Bearer ${makeToken('admin', null)}`)

    expect(res.status).toBe(404)
  })
})
