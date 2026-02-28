# shift-api

**Express.js + PostgreSQL + Redis + JWT認証 + Telegram通知**  
風俗店向けシフト管理バックエンドAPI

---

## 概要

既存の[シフト管理UI](../shift-manager.html)に接続するバックエンドAPIです。

```
キャストがシフト申請
    ↓ POST /shifts/request
shift-api（Express + JWT認証）
    ├── PostgreSQL — シフト・ユーザーデータ（永続）
    ├── Redis      — リフレッシュトークン・レートリミット（揮発性）
    └── Telegram   — 申請・承認・却下の通知（fire-and-forget）
```

---

## Redis統合の設計判断

| 用途 | 変更前 | 変更後 | 理由 |
|------|--------|--------|------|
| リフレッシュトークン | PostgreSQL | Redis | O(1)ルックアップ・TTL自動管理 |
| ログインレートリミット | express-rate-limitのメモリ | Redis | 複数プロセス間で共有可能 |
| ログイン記録（監査ログ） | — | PostgreSQL（維持） | 永続化が必要なため |

---

## 認証フロー

```
POST /auth/login
  → bcrypt.compare（タイミング攻撃対策: ユーザー不在時も実行）
  → アクセストークン（15分）発行
  → リフレッシュトークン（7日）をRedisに保存

POST /auth/refresh
  → redis.get(`refresh_token:${token}`) でO(1)検証
  → 新しいアクセストークン発行

POST /auth/logout
  → redis.del でトークンを即座に無効化
```

---

## ロール設計

| ロール | 権限 |
|--------|------|
| `admin` | 全店舗の操作・承認・拒否 |
| `manager` | 担当店舗のみ操作・承認 |
| `cast` | 自分のシフト参照・申請のみ |

```typescript
// 認証 + ロール + 店舗アクセス制御の3層
router.put('/:id/approve',
  authenticate,                  // JWTを検証
  authorize('admin', 'manager'), // ロールを確認
  async (req, res) => { ... }
)
```

---

## Telegram通知

| イベント | 通知先 | 設計 |
|---------|--------|------|
| シフト申請 | 店長 | fire-and-forget（通知失敗で業務は止まらない） |
| 申請承認 | キャスト本人 | 同上 |
| 申請却下 | キャスト本人 | 同上 |

LINEではなくTelegramを選ぶ理由: エンドツーエンド暗号化・本人確認不要・Bot APIが無料。

---

## テスト

```bash
npm test              # 全テスト実行
npm run test:watch    # ウォッチモード
npm run test:coverage # カバレッジ付き
```

### カバー範囲

- `auth.test.ts`    — 認証ミドルウェア（正常系・異常系・境界値）
- `redis.test.ts`   — Redisクライアント（モック使用）
- `shifts.test.ts`  — シフトAPIエンドポイント（DB・Redisモック使用）
- `telegram.test.ts` — Telegram通知（fetchモック使用）

---

## 起動

```bash
cp .env.example .env
npm install
npm run db:migrate
npm run dev
```

---

## セキュリティ実装一覧

- タイミング攻撃対策: ユーザー不在時もbcrypt.compareを実行
- ブルートフォース対策: RedisによるIP単位のレートリミット（15分/10回）
- 店舗アクセス制御: managerは自分の担当店舗のみ操作可
- トークン即時無効化: ログアウト時にRedisからDEL

---

## 関連リポジトリ

- [infra-iac](../infra-iac) — Docker Compose（Redis含む）
- [headless-wp](../headless-wp) — Next.js フロントエンド
- [media-pipeline](../media-pipeline) — メディア投稿パイプライン
