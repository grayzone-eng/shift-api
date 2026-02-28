// =============================================================================
// src/routes/shifts.ts — シフト管理ルート（Telegram通知統合済み）
//
// 通知タイミング:
//   POST /shifts/request     → 申請受付時に店長へ通知
//   PUT  /shifts/:id/approve → 承認時にキャストへ通知
//   PUT  /shifts/:id/reject  → 却下時にキャストへ通知
//
// 設計方針:
//   - 通知失敗は業務処理を止めない（fire-and-forget）
//   - TELEGRAM_BOT_TOKEN未設定時は通知をスキップ（開発環境に優しい）
// =============================================================================

import { Router } from 'express'
import { z } from 'zod'
import { query } from '../db/client.js'
import { authenticate, authorize } from '../middleware/auth.js'
import { getNotifier } from '../lib/telegram.js'

const router = Router()
router.use(authenticate)

const ShiftSchema = z.object({
  castId:    z.number().int().positive(),
  storeId:   z.number().int().positive(),
  shiftDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime:   z.string().regex(/^\d{2}:\d{2}$/),
})

const RequestSchema = z.object({
  shiftDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime:   z.string().regex(/^\d{2}:\d{2}$/),
  reason:    z.string().max(200).optional(),
})

// ── GET /shifts ───────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  const { storeId, date, castId } = req.query

  const effectiveStoreId = req.user!.role === 'manager'
    ? req.user!.storeId
    : storeId ? Number(storeId) : null

  let sql = `
    SELECT
      s.id, s.shift_date, s.start_time, s.end_time, s.status,
      c.id AS cast_id, c.name AS cast_name,
      st.id AS store_id, st.name AS store_name
    FROM app.shifts s
    JOIN app.casts c   ON s.cast_id  = c.id
    JOIN app.stores st ON s.store_id = st.id
    WHERE 1=1
  `
  const params: unknown[] = []

  if (effectiveStoreId) {
    params.push(effectiveStoreId)
    sql += ` AND s.store_id = $${params.length}`
  }
  if (date) {
    params.push(date)
    sql += ` AND s.shift_date = $${params.length}`
  }
  if (castId) {
    if (req.user!.role === 'cast' && req.user!.userId !== Number(castId)) {
      return res.status(403).json({ error: '他のキャストのシフトは参照できません' })
    }
    params.push(castId)
    sql += ` AND s.cast_id = $${params.length}`
  }

  sql += ' ORDER BY s.shift_date, s.start_time'
  const result = await query(sql, params)
  return res.json(result.rows)
})

// ── POST /shifts ──────────────────────────────────────────────────────────────
router.post('/', authorize('admin', 'manager'), async (req, res) => {
  const parsed = ShiftSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues })

  const { castId, storeId, shiftDate, startTime, endTime } = parsed.data

  if (req.user!.role === 'manager' && req.user!.storeId !== storeId) {
    return res.status(403).json({ error: '他店舗へのシフト追加はできません' })
  }

  try {
    const result = await query(
      `INSERT INTO app.shifts (cast_id, store_id, shift_date, start_time, end_time, status)
       VALUES ($1, $2, $3, $4, $5, 'confirmed') RETURNING *`,
      [castId, storeId, shiftDate, startTime, endTime]
    )
    return res.status(201).json(result.rows[0])
  } catch (err: any) {
    if (err.code === '23505') return res.status(409).json({ error: '同日に既にシフトが登録されています' })
    throw err
  }
})

// ── POST /shifts/request ──────────────────────────────────────────────────────
router.post('/request', authorize('cast', 'manager', 'admin'), async (req, res) => {
  const parsed = RequestSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues })

  const { shiftDate, startTime, endTime, reason } = parsed.data

  const castResult = await query<{ id: number; store_id: number; name: string; store_name: string }>(
    `SELECT c.id, c.store_id, c.name, s.name AS store_name
     FROM app.casts c JOIN app.stores s ON c.store_id = s.id
     WHERE c.user_id = $1`,
    [req.user!.userId]
  )

  const cast = castResult.rows[0]
  if (!cast) return res.status(404).json({ error: 'キャスト情報が見つかりません' })

  const result = await query(
    `INSERT INTO app.shifts (cast_id, store_id, shift_date, start_time, end_time, status, request_reason)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6)
     ON CONFLICT (cast_id, shift_date)
     DO UPDATE SET start_time=$4, end_time=$5, status='pending', request_reason=$6
     RETURNING *`,
    [cast.id, cast.store_id, shiftDate, startTime, endTime, reason ?? null]
  )

  // ── Telegram通知: 店長へシフト申請を通知（fire-and-forget） ──────────────────
  const notifier = getNotifier()
  if (notifier) {
    notifier.shiftRequested({
      castName:  cast.name,
      storeName: cast.store_name,
      shiftDate,
      startTime,
      endTime,
      reason,
    }).catch(err => console.error('[Telegram] 申請通知失敗:', err))
  }

  return res.status(201).json(result.rows[0])
})

// ── PUT /shifts/:id/approve ───────────────────────────────────────────────────
router.put('/:id/approve', authorize('admin', 'manager'), async (req, res) => {
  const result = await query<{
    id: number; shift_date: string; start_time: string; end_time: string
    cast_id: number; store_name: string
  }>(
    `UPDATE app.shifts s
     SET status = 'confirmed', approved_by = $1, approved_at = NOW()
     FROM app.stores st
     WHERE s.id = $2 AND s.status = 'pending' AND s.store_id = st.id
     RETURNING s.*, st.name AS store_name`,
    [req.user!.userId, req.params.id]
  )

  if (!result.rows[0]) {
    return res.status(404).json({ error: 'シフトが見つからないか、申請中状態ではありません' })
  }

  const shift = result.rows[0]

  // ── Telegram通知: キャストへ承認を通知 ────────────────────────────────────────
  const notifier = getNotifier()
  if (notifier) {
    // キャストのTelegram chat_idをDBから取得
    query<{ telegram_chat_id: string }>(
      'SELECT telegram_chat_id FROM app.users WHERE id = (SELECT user_id FROM app.casts WHERE id = $1)',
      [shift.cast_id]
    ).then(r => {
      const chatId = r.rows[0]?.telegram_chat_id
      if (chatId) {
        notifier.shiftApproved({
          castChatId: chatId,
          storeName:  shift.store_name,
          shiftDate:  shift.shift_date,
          startTime:  shift.start_time,
          endTime:    shift.end_time,
        }).catch(err => console.error('[Telegram] 承認通知失敗:', err))
      }
    }).catch(() => {})
  }

  return res.json(result.rows[0])
})

// ── PUT /shifts/:id/reject ────────────────────────────────────────────────────
router.put('/:id/reject', authorize('admin', 'manager'), async (req, res) => {
  const result = await query<{
    id: number; shift_date: string; cast_id: number; store_name: string
  }>(
    `UPDATE app.shifts s
     SET status = 'rejected', approved_by = $1, approved_at = NOW()
     FROM app.stores st
     WHERE s.id = $2 AND s.status = 'pending' AND s.store_id = st.id
     RETURNING s.*, st.name AS store_name`,
    [req.user!.userId, req.params.id]
  )

  if (!result.rows[0]) {
    return res.status(404).json({ error: 'シフトが見つからないか、申請中状態ではありません' })
  }

  const shift = result.rows[0]

  // ── Telegram通知: キャストへ却下を通知 ────────────────────────────────────────
  const notifier = getNotifier()
  if (notifier) {
    query<{ telegram_chat_id: string }>(
      'SELECT telegram_chat_id FROM app.users WHERE id = (SELECT user_id FROM app.casts WHERE id = $1)',
      [shift.cast_id]
    ).then(r => {
      const chatId = r.rows[0]?.telegram_chat_id
      if (chatId) {
        notifier.shiftRejected({
          castChatId: chatId,
          storeName:  shift.store_name,
          shiftDate:  shift.shift_date,
        }).catch(err => console.error('[Telegram] 却下通知失敗:', err))
      }
    }).catch(() => {})
  }

  return res.json(result.rows[0])
})

export default router
