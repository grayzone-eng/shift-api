// =============================================================================
// src/lib/telegram.ts — Telegram Bot通知クライアント
//
// LINEではなくTelegramを選ぶ理由:
//   - エンドツーエンド暗号化（秘密チャット）
//   - 本人確認なしでアカウント作成可能（匿名性）
//   - Bot APIが無料・無制限
//   - グループへの一斉送信が容易
//   - LINEはキャストの個人アカウントと紐づくリスクがある
//
// 通知タイミング:
//   - シフト申請が来たとき → 店長に通知
//   - 申請が承認されたとき → キャストに通知
//   - 申請が却下されたとき → キャストに通知
//   - バックアップ失敗     → adminに通知（将来拡張）
// =============================================================================

const TELEGRAM_API = 'https://api.telegram.org'

export interface TelegramConfig {
  botToken: string
  // chat_idは数値（個人）または文字列（グループ: -100xxxxxxxxxx形式）
  adminChatId:   string  // 管理者・オーナー
  managerChatId: string  // 店長（店舗ごとに設定する場合は別途Map管理）
}

// ── メッセージ送信ベース ───────────────────────────────────────────────────────
async function sendMessage(
  botToken: string,
  chatId: string,
  text: string,
  parseMode: 'HTML' | 'MarkdownV2' = 'HTML'
): Promise<void> {
  const url = `${TELEGRAM_API}/bot${botToken}/sendMessage`

  const res = await fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id:    chatId,
      text,
      parse_mode: parseMode,
    }),
  })

  if (!res.ok) {
    const body = await res.text()
    // 通知失敗はログに残すが、業務処理は止めない
    console.error(`[Telegram] 送信失敗: ${res.status} — ${body}`)
  }
}

// ── 通知テンプレート ──────────────────────────────────────────────────────────
export class TelegramNotifier {
  private token:         string
  private adminChatId:   string
  private managerChatId: string

  constructor(config: TelegramConfig) {
    this.token         = config.botToken
    this.adminChatId   = config.adminChatId
    this.managerChatId = config.managerChatId
  }

  // ── シフト申請通知（店長へ） ─────────────────────────────────────────────────
  async shiftRequested(params: {
    castName:  string
    storeName: string
    shiftDate: string
    startTime: string
    endTime:   string
    reason?:   string
  }): Promise<void> {
    const text = [
      `📋 <b>シフト申請</b>`,
      ``,
      `キャスト: <b>${params.castName}</b>`,
      `店舗: ${params.storeName}`,
      `日付: ${params.shiftDate}`,
      `時間: ${params.startTime} 〜 ${params.endTime}`,
      params.reason ? `理由: ${params.reason}` : null,
      ``,
      `管理画面から承認・却下してください。`,
    ].filter(Boolean).join('\n')

    await sendMessage(this.token, this.managerChatId, text)
  }

  // ── シフト承認通知（キャストへ） ─────────────────────────────────────────────
  async shiftApproved(params: {
    castChatId: string
    storeName:  string
    shiftDate:  string
    startTime:  string
    endTime:    string
  }): Promise<void> {
    const text = [
      `✅ <b>シフトが承認されました</b>`,
      ``,
      `店舗: ${params.storeName}`,
      `日付: <b>${params.shiftDate}</b>`,
      `時間: ${params.startTime} 〜 ${params.endTime}`,
      ``,
      `よろしくお願いします！`,
    ].join('\n')

    await sendMessage(this.token, params.castChatId, text)
  }

  // ── シフト却下通知（キャストへ） ─────────────────────────────────────────────
  async shiftRejected(params: {
    castChatId: string
    storeName:  string
    shiftDate:  string
  }): Promise<void> {
    const text = [
      `❌ <b>シフト申請が却下されました</b>`,
      ``,
      `店舗: ${params.storeName}`,
      `日付: ${params.shiftDate}`,
      ``,
      `詳細は店長にお問い合わせください。`,
    ].join('\n')

    await sendMessage(this.token, params.castChatId, text)
  }

  // ── システムアラート（adminへ） ──────────────────────────────────────────────
  async systemAlert(message: string): Promise<void> {
    const text = `🚨 <b>システムアラート</b>\n\n${message}`
    await sendMessage(this.token, this.adminChatId, text)
  }
}

// ── シングルトン（環境変数から初期化） ────────────────────────────────────────
let _notifier: TelegramNotifier | null = null

export function getNotifier(): TelegramNotifier | null {
  const token         = process.env.TELEGRAM_BOT_TOKEN
  const adminChatId   = process.env.TELEGRAM_ADMIN_CHAT_ID
  const managerChatId = process.env.TELEGRAM_MANAGER_CHAT_ID

  if (!token || !adminChatId || !managerChatId) {
    // 環境変数未設定の場合はnullを返す（通知をスキップ）
    return null
  }

  if (!_notifier) {
    _notifier = new TelegramNotifier({ botToken: token, adminChatId, managerChatId })
  }

  return _notifier
}
