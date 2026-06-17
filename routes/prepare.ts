import { Router, Request, Response } from 'express'
import QRCode from 'qrcode'
import { createSession } from '../lib/sessions'
import { getDocumentHash, SIGNATURE_SLOTS } from '../lib/pdfSigner'
import { registerDocument } from '../lib/documentStore'
import { resolveTitle } from '../lib/resolveTitle'
import { fetchDocumentSigdata, getFileserverUrl, getModule, getFiledb } from '../lib/platformConfig'

const router = Router()

router.all('/', async (req: Request, res: Response) => {
  const docId   = (req.query.docId   ?? req.body?.docId)   as string | undefined
  const module_ = (req.query.module  ?? req.body?.module)  as string | undefined
  const fileds_ = (req.query.fileds  ?? req.body?.fileds)  as string | undefined
  if (!docId) return res.status(400).json({ error: 'docId query parameter is required' })

  console.log(`[prepare] ── incoming request ──────────────────`)
  console.log(`[prepare] docId    = ${docId}`)
  console.log(`[prepare] module_  = ${module_ ?? '(from config)'}`)
  console.log(`[prepare] fileds_  = ${fileds_ ?? '(from config)'}`)

  try {
    const base   = await getFileserverUrl()
    const module = module_ || getModule()
    const filedb = fileds_ || getFiledb()

    console.log(`[prepare] fileserver = ${base}`)
    console.log(`[prepare] module     = ${module}`)
    console.log(`[prepare] filedb     = ${filedb}`)
    console.log(`[prepare] source PDF = ${base}/file/${module}/${filedb}/${docId}`)

    console.log(`[prepare] resolving title...`)
    const pdfTitle = await resolveTitle(docId)
    console.log(`[prepare] pdfTitle = ${pdfTitle}`)

    await registerDocument(docId, pdfTitle)

    const sigdata = await fetchDocumentSigdata(docId)
    const signedSlotIndices: number[] = Array.isArray(sigdata) ? sigdata.map((s: any) => s.slotIndex) : []
    if (signedSlotIndices.length > 0) {
      console.log(`[prepare] already signed slots = ${JSON.stringify(signedSlotIndices)}`)
    } else {
      console.log(`[prepare] no sigdata in DB — document not yet signed`)
    }

    const nextSlotIndex = SIGNATURE_SLOTS.findIndex((_, i) => !signedSlotIndices.includes(i))
    if (nextSlotIndex === -1) {
      console.log(`[prepare] all slots signed — returning allSigned: true`)
      return res.json({ allSigned: true })
    }
    console.log(`[prepare] next slot index = ${nextSlotIndex} (${SIGNATURE_SLOTS[nextSlotIndex]?.label})`)

    const slot    = SIGNATURE_SLOTS[nextSlotIndex]
    console.log(`[prepare] computing document hash...`)
    const docHash = await getDocumentHash(docId, module_, fileds_)
    console.log(`[prepare] docHash = ${docHash}`)

    const token = createSession(docId, docHash, nextSlotIndex, undefined, module_, fileds_)
    console.log(`[prepare] session token = ${token}`)

    const payload = JSON.stringify({ token, docHash, docId, pdfTitle })
    console.log(`[prepare] QR payload = ${payload}`)

    const qrCodeDataUrl = await QRCode.toDataURL(payload, { width: 300, margin: 2, errorCorrectionLevel: 'M' })
    console.log(`[prepare] QR code generated ✓`)

    const expiresIn = 120
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString()
    res.json({
      qrCode: qrCodeDataUrl, token, docHash, expiresIn, expiresAt,
      signatureArea: slot, slotIndex: nextSlotIndex,
      totalSlots: SIGNATURE_SLOTS.length, slotLabel: slot.label,
    })
  } catch (error) {
    console.error('[prepare] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

export default router
