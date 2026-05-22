import { Router, Request, Response } from 'express'
import fs from 'fs'
import path from 'path'
import { SIGNATURE_SLOTS } from '../lib/pdfSigner'

const router   = Router()
const PDFS_DIR = process.env.PDFS_DIR || path.join(process.cwd(), 'pdfs')

router.get('/', (req: Request, res: Response) => {
  const docId = req.query.docId as string | undefined
  if (!docId) return res.status(400).json({ error: 'docId required' })

  const safeId      = docId.replace(/[^a-zA-Z0-9_-]/g, '')
  const sigDataPath = path.join(PDFS_DIR, 'signed', `${safeId}.sig.json`)

  let signed = false
  if (fs.existsSync(sigDataPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(sigDataPath, 'utf8'))
      signed = Array.isArray(raw) && raw.length >= SIGNATURE_SLOTS.length
    } catch { /* treat as unsigned */ }
  }

  res.json({ signed })
})

export default router
