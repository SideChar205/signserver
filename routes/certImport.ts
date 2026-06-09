import { Router, Request, Response } from 'express'
import QRCode from 'qrcode'
import crypto from 'crypto'

const router = Router()

type SessionStatus = 'pending' | 'connected' | 'delivered' | 'done'

interface CertSession {
  token:     string
  status:    SessionStatus
  p12?:      string
  expiresAt: Date
}

const sessions = new Map<string, CertSession>()
const TTL_MS   = 10 * 60 * 1000 // 10 minutes

// Cleanup expired sessions every minute
setInterval(() => {
  const now = new Date()
  for (const [token, session] of sessions.entries()) {
    if (session.expiresAt < now) {
      sessions.delete(token)
      console.log(`[cert-import] expired session removed: ${token}`)
    }
  }
}, 60_000)

// ── POST /api/cert-import/init ────────────────────────────────────────────────
// Web calls this to create a session and get a QR code
router.all('/init', async (_req: Request, res: Response) => {
  try {
    const token     = crypto.randomUUID()
    const serverUrl = process.env.SERVER_URL || 'http://localhost:4000'
    const expiresAt = new Date(Date.now() + TTL_MS)

    sessions.set(token, { token, status: 'pending', expiresAt })
    console.log(`[cert-import] session created: ${token}`)

    const payload = JSON.stringify({
      action:     'cert_connect',
      token,
      connectUrl: `${serverUrl}/api/cert-import/connect`,
      fetchUrl:   `${serverUrl}/api/cert-import/fetch`,
      doneUrl:    `${serverUrl}/api/cert-import/done`,
    })

    const qrCode = await QRCode.toDataURL(payload, {
      width: 300, margin: 2, errorCorrectionLevel: 'M',
    })

    res.json({ qrCode, token, expiresAt })
  } catch (err: any) {
    console.error('[cert-import] init error:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ── POST /api/cert-import/connect ─────────────────────────────────────────────
// Mobile calls this after scanning the QR
router.post('/connect', (req: Request, res: Response) => {
  const { token } = req.body ?? {}
  if (!token) return res.status(400).json({ error: 'token is required' })

  const session = sessions.get(token)
  if (!session)                   return res.status(404).json({ error: 'Session not found' })
  if (session.expiresAt < new Date()) {
    sessions.delete(token)
    return res.status(410).json({ error: 'Session expired' })
  }

  session.status = 'connected'
  console.log(`[cert-import] mobile connected: ${token}`)
  res.json({ status: 'connected' })
})

// ── GET /api/cert-import/status ───────────────────────────────────────────────
// Web polls this to know when mobile has connected or when done
router.get('/status', (req: Request, res: Response) => {
  const token = req.query.token as string
  if (!token) return res.status(400).json({ error: 'token is required' })

  const session = sessions.get(token)
  if (!session) return res.status(404).json({ error: 'Session not found' })

  if (session.expiresAt < new Date()) {
    sessions.delete(token)
    return res.status(410).json({ error: 'Session expired' })
  }

  res.json({ status: session.status })
})

// ── POST /api/cert-import/deliver ─────────────────────────────────────────────
// Web sends the P12 after mobile has connected
router.post('/deliver', (req: Request, res: Response) => {
  const { token, p12 } = req.body ?? {}
  if (!token) return res.status(400).json({ error: 'token is required' })
  if (!p12)   return res.status(400).json({ error: 'p12 is required' })

  const session = sessions.get(token)
  if (!session)                       return res.status(404).json({ error: 'Session not found' })
  if (session.status !== 'connected') return res.status(409).json({ error: 'Mobile has not connected yet' })
  if (session.expiresAt < new Date()) {
    sessions.delete(token)
    return res.status(410).json({ error: 'Session expired' })
  }

  session.p12    = p12
  session.status = 'delivered'
  console.log(`[cert-import] P12 delivered for token: ${token}`)
  res.json({ status: 'delivered' })
})

// ── GET /api/cert-import/fetch ────────────────────────────────────────────────
// Mobile polls this until P12 is available
router.get('/fetch', (req: Request, res: Response) => {
  const token = req.query.token as string
  if (!token) return res.status(400).json({ error: 'token is required' })

  const session = sessions.get(token)
  if (!session) return res.status(404).json({ error: 'Session not found' })

  if (session.expiresAt < new Date()) {
    sessions.delete(token)
    return res.status(410).json({ error: 'Session expired' })
  }

  if (session.status !== 'delivered') {
    return res.json({ status: session.status }) // still waiting
  }

  console.log(`[cert-import] P12 fetched by mobile: ${token}`)
  res.json({ status: 'delivered', p12: session.p12 })
})

// ── POST /api/cert-import/done ────────────────────────────────────────────────
// Mobile calls this after successfully importing — wipes session + P12
router.post('/done', (req: Request, res: Response) => {
  const { token } = req.body ?? {}
  if (!token) return res.status(400).json({ error: 'token is required' })

  const session = sessions.get(token)
  if (!session) return res.status(404).json({ error: 'Session not found' })

  sessions.delete(token)
  console.log(`[cert-import] session wiped after import: ${token}`)
  res.json({ status: 'done' })
})

export default router
