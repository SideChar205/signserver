import { Router, Request, Response } from 'express'
import fs from 'fs'
import path from 'path'
import { overlaySignaturePlaceholders } from '../lib/pdfSigner'

const router            = Router()
const PDFS_DIR          = process.env.PDFS_DIR          || path.join(process.cwd(), 'pdfs')
const UPLOAD_SERVER_URL = process.env.UPLOAD_SERVER_URL || 'http://localhost:9004'

router.get('/:id', async (req: Request, res: Response) => {
  const { id } = req.params
  const type   = (req.query.type as string) || 'original'
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '')

  if (!safeId) return res.status(400).json({ error: 'Invalid document ID' })

  let pdfBytes: Buffer

  if (type === 'original') {
    // Fetch original PDF from the upload server
    try {
      const upstream = await fetch(`${UPLOAD_SERVER_URL}/file/pdfviewer/filedb/${safeId}`, {
        headers: { 'x-access-key': process.env.UPLOAD_SERVER_ACCESS_KEY || '' },
      })
      if (!upstream.ok) return res.status(404).json({ error: `Upload server: ${upstream.status}` })
      pdfBytes = Buffer.from(await upstream.arrayBuffer())
    } catch (e) {
      return res.status(502).json({ error: `Could not reach upload server: ${(e as Error).message}` })
    }

    try {
      pdfBytes = await overlaySignaturePlaceholders(pdfBytes)
    } catch (e) {
      console.warn('[document] Could not overlay placeholders:', (e as Error).message)
    }
  } else {
    // Signed PDFs are stored locally
    const pdfPath = path.join(PDFS_DIR, 'signed', `${safeId}.pdf`)
    if (!fs.existsSync(pdfPath)) return res.status(404).json({ error: `Signed PDF not found: ${safeId}.pdf` })
    pdfBytes = fs.readFileSync(pdfPath)
  }

  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${safeId}-${type}.pdf"`,
    'Cache-Control': 'no-store',
  }).send(pdfBytes)
})

export default router
