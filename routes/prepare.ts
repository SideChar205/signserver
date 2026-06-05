import { Router, Request, Response } from 'express'
import QRCode from 'qrcode'
import fs from 'fs'
import path from 'path'
import { createSession } from '../lib/sessions'
import { getDocumentHash, SIGNATURE_SLOTS } from '../lib/pdfSigner'
import { registerDocument } from '../lib/documentStore'
import { resolveTitle } from '../lib/resolveTitle'

const router  = Router()
const PDFS_DIR = process.env.PDFS_DIR || path.join(process.cwd(), 'pdfs')

router.all('/', async (req: Request, res: Response) => {
  const docId   = (req.query.docId   ?? req.body?.docId)   as string | undefined
  const module_ = (req.query.module  ?? req.body?.module)  as string | undefined
  const fileds_ = (req.query.fileds  ?? req.body?.fileds)  as string | undefined
  if (!docId) return res.status(400).json({ error: 'docId query parameter is required' })

  try {
    const uploadUrl = process.env.UPLOAD_SERVER_URL || 'http://localhost:9004'
    const module    = module_ || process.env.UPLOAD_MODULE || 'pdfviewer'
    const filedb    = fileds_ || process.env.UPLOAD_FILEDB || 'filedb'
    console.log(`[prepare] docId=${docId}`)
    console.log(`[prepare] source: ${uploadUrl}/file/${module}/${filedb}/${docId}`)
    console.log(`[prepare] PDFS_DIR: ${PDFS_DIR}`)

    const pdfTitle = await resolveTitle(docId)
    await registerDocument(docId, pdfTitle)

    const sigDataPath = path.join(PDFS_DIR, 'signed', `${docId}.sig.json`)
    let signedSlotIndices: number[] = []
    if (fs.existsSync(sigDataPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(sigDataPath, 'utf8'))
        if (Array.isArray(raw)) signedSlotIndices = raw.map((s: any) => s.slotIndex)
      } catch { /* ignore */ }
    }

    const nextSlotIndex = SIGNATURE_SLOTS.findIndex((_, i) => !signedSlotIndices.includes(i))
    if (nextSlotIndex === -1) return res.json({ allSigned: true })

    const slot      = SIGNATURE_SLOTS[nextSlotIndex]
    const docHash   = await getDocumentHash(docId, module_, fileds_)
    const token     = createSession(docId, docHash, nextSlotIndex, undefined, module_, fileds_)
    const serverUrl = process.env.SERVER_URL || 'http://localhost:4000'

    const payload = JSON.stringify({ token, docHash, docId, serverUrl, pdfTitle })

    const qrCodeDataUrl = await QRCode.toDataURL(payload, { width: 300, margin: 2, errorCorrectionLevel: 'M' })

    res.json({
      qrCode: qrCodeDataUrl, token, docHash, expiresIn: 600,
      signatureArea: slot, slotIndex: nextSlotIndex,
      totalSlots: SIGNATURE_SLOTS.length, slotLabel: slot.label,
    })
  } catch (error) {
    console.error('[prepare] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

export default router
