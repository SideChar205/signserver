import { Router, Request, Response } from 'express'
import QRCode from 'qrcode'
import crypto from 'crypto'
import { publishCertImportDone } from '../lib/redisPublisher'

const router = Router()

type SessionStatus = 'pending' | 'fetched' | 'done'

interface CertSession {
  token:     string
  docId:     string
  status:    SessionStatus
  p12:       string
  expiresAt: Date
}

const sessions = new Map<string, CertSession>()
const TTL_MS   = 10 * 60 * 1000 // 10 minutes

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
// Desktop uploads P12 → signing server stores in memory → returns QR.
// Mobile scans the QR, gets the token, and fetches the P12 via /fetch.
router.all('/init', async (req: Request, res: Response) => {
  try {
    const { p12, docId = '' } = req.body ?? {}
    if (!p12) return res.status(400).json({ error: 'p12 is required' })

    const token     = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + TTL_MS)

    sessions.set(token, { token, docId, status: 'pending', p12, expiresAt })
    console.log(`[cert-import] session created token=${token} docId=${docId}`)

    const payload = JSON.stringify({
      action:   'cert_import',
      token,
      fetchUrl: `/cert-import/fetch`,
      doneUrl:  `/cert-import/done`,
    })

    const qrCode = await QRCode.toDataURL(payload, {
      width: 300, margin: 2, errorCorrectionLevel: 'M',
    })

    res.json({ qrCode, token, expiresAt, payload: JSON.parse(payload) })
  } catch (err: any) {
    console.error('[cert-import] init error:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ── GET /api/cert-import/status ───────────────────────────────────────────────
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

// ── GET /api/cert-import/fetch ────────────────────────────────────────────────
// Mobile calls this (via mobileapi/signing/cert-import/fetch) after scanning QR.
// Returns the stored P12 and marks the session as fetched.
router.get('/fetch', (req: Request, res: Response) => {
  const token = req.query.token as string
  if (!token) return res.status(400).json({ error: 'token is required' })

  const session = sessions.get(token)
  if (!session) return res.status(404).json({ error: 'Token not found' })
  if (session.expiresAt < new Date()) {
    sessions.delete(token)
    return res.status(410).json({ error: 'Token expired' })
  }

  session.status = 'fetched'
  console.log(`[cert-import] P12 fetched by mobile token=${token}`)
  res.json({ p12: session.p12 })
})

// ── GET /api/cert-import/next-step ───────────────────────────────────────────
router.get('/next-step', (_req: Request, res: Response) => {
  res.json(2)
})

// ── POST /api/cert-import/done ────────────────────────────────────────────────
// Mobile calls this after importing — wipes session and notifies desktop.
router.post('/done', async (req: Request, res: Response) => {
  const { token } = req.body ?? {}
  if (!token) return res.status(400).json({ error: 'token is required' })

  sessions.delete(token)
  console.log(`[cert-import] session wiped token=${token}`)

  publishCertImportDone(token).catch(() => {})
  res.json({ status: 'done' })
})

export default router
