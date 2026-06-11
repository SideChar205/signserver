import { Router, Request, Response } from 'express'
import crypto from 'crypto'
import { getFileserverUrl, getModule, getFiledb, getAccessKey } from '../lib/platformConfig'

const router = Router()

const ALGORITHM  = 'aes-256-gcm'
const IV_LEN  = 12
const TAG_LEN = 16 // AES-GCM auth tag length — used by client to parse the payload
const ENCRYPT_KEY = process.env.PDF_ENCRYPT_KEY ?? ''

interface PdfToken {
  docId:     string
  expiresAt: Date
}

const tokens = new Map<string, PdfToken>()
const TTL_MS = 30_000 // 30 seconds

setInterval(() => {
  const now = new Date()
  for (const [token, entry] of tokens.entries()) {
    if (entry.expiresAt < now) tokens.delete(token)
  }
}, 30_000)

// POST /api/pdf/token
router.post('/token', (req: Request, res: Response) => {
  const { docId } = req.body ?? {}
  if (!docId) return res.status(400).json({ error: 'docId is required' })

  const token     = crypto.randomUUID()
  const expiresAt = new Date(Date.now() + TTL_MS)
  tokens.set(token, { docId, expiresAt })

  console.log(`[pdf-serve] token created docId=${docId}`)
  res.json({ token })
})

// GET /api/pdf/serve/:token
router.get('/serve/:token', async (req: Request, res: Response) => {
  const { token } = req.params
  const entry     = tokens.get(token)

  if (!entry)                     return res.status(404).json({ error: 'Token not found or already used' })
  if (entry.expiresAt < new Date()) {
    tokens.delete(token)
    return res.status(410).json({ error: 'Token expired' })
  }

  tokens.delete(token) // one-time use
  console.log(`[pdf-serve] serving docId=${entry.docId}`)

  try {
    const base     = await getFileserverUrl()
    const upstream = await fetch(`${base}/file/${getModule()}/${getFiledb()}/${entry.docId}`, {
      headers: { 'x-access-key': getAccessKey() },
    })
    if (!upstream.ok) return res.status(upstream.status).json({ error: `Fileserver returned ${upstream.status}` })

    const pdfBytes = Buffer.from(await upstream.arrayBuffer())

    if (!ENCRYPT_KEY) {
      console.warn('[pdf-serve] PDF_ENCRYPT_KEY not set — serving raw (not recommended)')
      return res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }).send(pdfBytes)
    }

    const key    = Buffer.from(ENCRYPT_KEY, 'hex')
    const iv     = crypto.randomBytes(IV_LEN)
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv)

    const encrypted = Buffer.concat([cipher.update(pdfBytes), cipher.final()])
    const tag       = cipher.getAuthTag()

    // Layout: IV (12) + TAG (16) + encrypted data
    const payload = Buffer.concat([iv, tag, encrypted])

    res.set({
      'Content-Type':           'application/octet-stream',
      'Cache-Control':          'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    }).send(payload)
  } catch (err: any) {
    console.error('[pdf-serve] error:', err.message)
    res.status(500).json({ error: err.message })
  }
})

export default router
