import { Router, Request, Response } from 'express'
import forge from 'node-forge'
import fs from 'fs'
import path from 'path'
import { getSession, updateSession } from '../lib/sessions'
import { embedSignature, embedClientSignature, SIGNATURE_SLOTS } from '../lib/pdfSigner'
import { recordSigningDetails } from '../lib/documentStore'
import { pendingPolls } from '../lib/pendingPolls'
import { publishSigningComplete } from '../lib/redisPublisher'

const PDFS_DIR          = process.env.PDFS_DIR          || path.join(process.cwd(), 'pdfs')
const UPLOAD_SERVER_URL = process.env.UPLOAD_SERVER_URL || 'http://localhost:9004'
const UPLOAD_ACCESS_KEY = process.env.UPLOAD_SERVER_ACCESS_KEY || ''
const UPLOAD_MODULE     = process.env.UPLOAD_MODULE || 'pdfviewer'
const UPLOAD_FILEDB     = process.env.UPLOAD_FILEDB || 'filedb'

const SOCKET_SERVER_URL = process.env.SOCKET_SERVER_URL || 'http://192.168.2.15:3001'

async function notifyUploadServer(docId: string): Promise<void> {
  const sigDataPath   = path.join(PDFS_DIR, 'signed', `${docId}.sig.json`)
  const signedPdfPath = path.join(PDFS_DIR, 'signed', `${docId}.pdf`)

  console.log('[notifyUploadServer] sigDataPath exists:', fs.existsSync(sigDataPath))
  console.log('[notifyUploadServer] signedPdfPath exists:', fs.existsSync(signedPdfPath))

  if (!fs.existsSync(sigDataPath) || !fs.existsSync(signedPdfPath)) return

  // Fetch original filename so PATCH doesn't overwrite it with the docId
  let originalName = `${docId}.pdf`
  try {
    const metaRes = await fetch(`${UPLOAD_SERVER_URL}/dir/${UPLOAD_MODULE}/${UPLOAD_FILEDB}`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-key': UPLOAD_ACCESS_KEY },
      body:    JSON.stringify({ filter: { _id: docId }, paging: { limit: 1 } }),
    })
    if (metaRes.ok) {
      const meta = await metaRes.json() as any
      originalName = meta?.files?.[0]?.originalName ?? originalName
      console.log('[notifyUploadServer] resolved originalName:', originalName)
    }
  } catch { /* keep fallback */ }

  // Step 1: Replace the original file on the upload server with the signed PDF
  const formData = new FormData()
  const blob     = new Blob([fs.readFileSync(signedPdfPath)], { type: 'application/pdf' })
  formData.append('file', blob, originalName)

  const patchUrl = `${UPLOAD_SERVER_URL}/file/${UPLOAD_MODULE}/${UPLOAD_FILEDB}/${docId}`
  console.log('[notifyUploadServer] PATCHing to:', patchUrl)

  const patchRes = await fetch(patchUrl, {
    method: 'PATCH',
    headers: { 'x-access-key': UPLOAD_ACCESS_KEY },
    body: formData,
  })
  console.log('[notifyUploadServer] PATCH status:', patchRes.status)

  // await fetch(`${UPLOAD_SERVER_URL}/file/${UPLOAD_MODULE}/${UPLOAD_FILEDB}/${docId}`, {
  //   method: 'PATCH',
  //   headers: { 'x-access-key': UPLOAD_ACCESS_KEY },
  //   body: formData,
  // })

  // Step 2: PATCH signers onto the same record — fileId = docId (same record now holds signed PDF)
  const raw          = JSON.parse(fs.readFileSync(sigDataPath, 'utf8'))
  const sigDataArray = Array.isArray(raw) ? raw : [raw]

  const signers = sigDataArray.map((s: any) => ({
    signer:   s.fullName,
    role:     SIGNATURE_SLOTS[s.slotIndex]?.label ?? `Slot ${s.slotIndex}`,
    date:     s.timestamp.slice(0, 10),
    position: s.position,
    docHash:  s.docHash,
  }))

  const signersPatchRes = await fetch(patchUrl, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-access-key': UPLOAD_ACCESS_KEY },
    body: JSON.stringify({ signers, status: 'signed' }),
  })
  console.log('[notifyUploadServer] signers PATCH status:', signersPatchRes.status)

  // await fetch(`${UPLOAD_SERVER_URL}/file/${UPLOAD_MODULE}/${UPLOAD_FILEDB}/${docId}`, {
  //   method: 'PATCH',
  //   headers: { 'Content-Type': 'application/json', 'x-access-key': UPLOAD_ACCESS_KEY },
  //   body: JSON.stringify({ signers }),
  // })
}

const router = Router()

router.post('/', async (req: Request, res: Response) => {
  const { token, signature, certificate, fullName, position, signatureImage } = req.body

  if (!token || !signature || !certificate) {
    return res.status(400).json({ error: 'token, signature, and certificate are all required' })
  }

  const session = getSession(token)
  if (!session) return res.status(404).json({ error: 'Session not found or has expired' })
  if (session.status === 'signed') return res.status(409).json({ error: 'Document has already been signed' })

  try {
    if (session.prePreparedPdf && session.cmsDer && session.pendingSlotDataJson) {
      const pdf = session.prePreparedPdf
      const byteRangeMatch = pdf.toString('latin1').match(/\/ByteRange \[(\d+) (\d+) (\d+) (\d+)\]/)
      if (!byteRangeMatch) throw new Error('ByteRange not found in pre-prepared PDF')
      const byteRange = [1, 2, 3, 4].map(i => parseInt(byteRangeMatch[i]))
      await embedClientSignature(
        session.docId, signature, session.certPem ?? certificate,
        session.prePreparedPdf, byteRange, session.pendingSlotDataJson,
        session.cmsDer, session.signedAttrsDer,
      )
    } else {
      await embedSignature(session.docId, session.slotIndex, signature, certificate, fullName, position, signatureImage)
    }

    updateSession(token, { status: 'signed', signature, certificate })

    publishSigningComplete(session.docId)
      .catch((err: Error) => console.error('[sign] redis notify failed:', err.message))

    console.log('[sign] notifying socket server, channelid:', session.docId)
    fetch(`${SOCKET_SERVER_URL}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channelid: session.docId,
        message: 'signed'
      })
    }).then(res => console.log('[sign] socket notify status:', res.status))
      .catch((err: Error) => console.error('[sign] socket notify failed:', err.message))

    const timestamp = new Date().toISOString()
    const slotLabel = SIGNATURE_SLOTS[session.slotIndex]?.label ?? `Slot ${session.slotIndex}`
    let signerCN = fullName?.trim() || 'Unknown'
    try {
      const cert = forge.pki.certificateFromPem(certificate)
      signerCN = cert.subject.getField('CN')?.value ?? signerCN
    } catch { /* fall back */ }

    recordSigningDetails(session.docId, signerCN, {
      fullName: signerCN,
      position: session.position?.trim() || position?.trim() || '',
      slotLabel, docHash: session.docHash, timestamp,
    }).catch((err: Error) => console.error('[sign] recordSigningDetails failed:', err.message))

    notifyUploadServer(session.docId)
      .catch((err: Error) => console.error('[sign] notifyUploadServer failed:', err.message))

    if (pendingPolls.has(token)) {
      const resolve = pendingPolls.get(token)!
      pendingPolls.delete(token)
      resolve({ status: 'signed', docId: session.docId })
    }

    res.json({ status: 'ok', docId: session.docId })
  } catch (error) {
    console.error('[sign] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

export default router
