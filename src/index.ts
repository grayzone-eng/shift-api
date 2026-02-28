// =============================================================================
// src/index.ts — Expressアプリケーション（Redis統合済み）
// =============================================================================

import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import authRouter   from './routes/auth.js'
import shiftsRouter from './routes/shifts.js'
import { connectRedis } from './lib/redis.js'

const app  = express()
const PORT = Number(process.env.PORT ?? 3001)

app.use(helmet())
app.use(cors({ origin: process.env.FRONTEND_URL ?? 'http://localhost:3000', credentials: true }))
app.use(express.json({ limit: '1mb' }))

const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 100, standardHeaders: true, legacyHeaders: false })

app.use('/auth',   authRouter)
app.use('/shifts', apiLimiter, shiftsRouter)

app.get('/health', (_, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }))

app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[ERROR]', err.message)
  res.status(500).json({ error: 'サーバーエラーが発生しました' })
})

async function bootstrap() {
  await connectRedis()
  app.listen(PORT, () => console.log(`[shift-api] http://localhost:${PORT}`))
}

bootstrap().catch(err => { console.error('起動失敗:', err); process.exit(1) })

export default app
