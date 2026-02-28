// =============================================================================
// src/tests/redis.test.ts — Redisクライアントのユニットテスト
//
// Redisクライアントはモックに差し替えてテストする
// 実際のRedisへの接続は不要（ユニットテストの原則）
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'

// redis モジュール全体をモック
vi.mock('redis', () => {
  const mockRedis = {
    isOpen:     false,
    connect:    vi.fn().mockResolvedValue(undefined),
    setEx:      vi.fn().mockResolvedValue('OK'),
    get:        vi.fn(),
    del:        vi.fn().mockResolvedValue(1),
    incr:       vi.fn(),
    expire:     vi.fn().mockResolvedValue(1),
    ttl:        vi.fn(),
    sMembers:   vi.fn().mockResolvedValue([]),
    multi:      vi.fn().mockReturnValue({ del: vi.fn().mockReturnThis(), exec: vi.fn() }),
    on:         vi.fn(),
  }
  return { createClient: vi.fn(() => mockRedis) }
})

// モック後にimport
import { refreshTokens, loginRateLimit, TTL, keys } from '../lib/redis.js'
import { createClient } from 'redis'

const mockRedis = createClient() as any

// ── refreshTokens ─────────────────────────────────────────────────────────────
describe('refreshTokens', () => {

  beforeEach(() => vi.clearAllMocks())

  it('set: 正しいキー・TTL・JSON値でsetExを呼ぶ', async () => {
    const token   = 'test-refresh-token-xyz'
    const payload = { userId: 1, storeId: 2, role: 'manager' }

    await refreshTokens.set(token, payload)

    expect(mockRedis.setEx).toHaveBeenCalledWith(
      keys.refreshToken(token),
      TTL.REFRESH_TOKEN,
      JSON.stringify(payload)
    )
  })

  it('get: 存在するトークンはパースされたオブジェクトを返す', async () => {
    const payload = { userId: 3, storeId: 1, role: 'cast' }
    mockRedis.get.mockResolvedValueOnce(JSON.stringify(payload))

    const result = await refreshTokens.get('valid-token')

    expect(result).toEqual(payload)
  })

  it('get: 存在しないトークンはnullを返す', async () => {
    mockRedis.get.mockResolvedValueOnce(null)

    const result = await refreshTokens.get('nonexistent-token')

    expect(result).toBeNull()
  })

  it('revoke: 正しいキーでdelを呼ぶ', async () => {
    const token = 'token-to-revoke'

    await refreshTokens.revoke(token)

    expect(mockRedis.del).toHaveBeenCalledWith(keys.refreshToken(token))
  })
})

// ── loginRateLimit ────────────────────────────────────────────────────────────
describe('loginRateLimit', () => {

  beforeEach(() => vi.clearAllMocks())

  it('increment: 初回呼び出しでincrとexpireの両方を呼ぶ', async () => {
    mockRedis.incr.mockResolvedValueOnce(1)  // 初回 = 1

    const count = await loginRateLimit.increment('192.168.1.1')

    expect(count).toBe(1)
    expect(mockRedis.incr).toHaveBeenCalledWith(keys.loginRate('192.168.1.1'))
    expect(mockRedis.expire).toHaveBeenCalledWith(
      keys.loginRate('192.168.1.1'),
      TTL.LOGIN_RATE
    )
  })

  it('increment: 2回目以降はexpireを呼ばない（TTLは初回のみ設定）', async () => {
    mockRedis.incr.mockResolvedValueOnce(2)  // 2回目

    await loginRateLimit.increment('192.168.1.2')

    expect(mockRedis.expire).not.toHaveBeenCalled()
  })

  it('increment: カウント値をそのまま返す', async () => {
    mockRedis.incr.mockResolvedValueOnce(7)

    const count = await loginRateLimit.increment('10.0.0.1')

    expect(count).toBe(7)
  })

  it('status: countとttlを正しく返す', async () => {
    mockRedis.get.mockResolvedValueOnce('5')
    mockRedis.ttl.mockResolvedValueOnce(600)

    const status = await loginRateLimit.status('10.0.0.2')

    expect(status).toEqual({ count: 5, ttl: 600 })
  })

  it('status: キーが存在しない場合はcount=0を返す', async () => {
    mockRedis.get.mockResolvedValueOnce(null)
    mockRedis.ttl.mockResolvedValueOnce(-2)  // キーなし

    const status = await loginRateLimit.status('10.0.0.3')

    expect(status.count).toBe(0)
    expect(status.ttl).toBe(0)  // Math.max(-2, 0) = 0
  })

  it('reset: 正しいキーでdelを呼ぶ', async () => {
    await loginRateLimit.reset('172.16.0.1')

    expect(mockRedis.del).toHaveBeenCalledWith(keys.loginRate('172.16.0.1'))
  })
})

// ── keys ──────────────────────────────────────────────────────────────────────
describe('keys（キー生成ヘルパー）', () => {

  it('refreshTokenキーのプレフィックスが正しい', () => {
    expect(keys.refreshToken('abc123')).toBe('refresh_token:abc123')
  })

  it('loginRateキーのプレフィックスが正しい', () => {
    expect(keys.loginRate('1.2.3.4')).toBe('rate_limit:login:1.2.3.4')
  })

  it('sessionキーのプレフィックスが正しい', () => {
    expect(keys.session(42)).toBe('session:42')
  })
})
