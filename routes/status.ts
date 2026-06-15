import { Router, Request, Response } from 'express'
import { SIGNATURE_SLOTS } from '../lib/pdfSigner'
import { fetchDocumentSigdata } from '../lib/platformConfig'

const router = Router()

router.all('/', async (req: Request, res: Response) => {
  const docId = (req.query.docId ?? req.body?.docId ?? req.query._id ?? req.body?._id) as string | undefined
  if (!docId) return res.status(400).json({ error: 'docId required' })

  console.log(`[status] checking docId: ${docId}`)

  const sigdata = await fetchDocumentSigdata(docId)
  const signed  = Array.isArray(sigdata) && sigdata.length >= SIGNATURE_SLOTS.length

  console.log(`[status] docId: ${docId}, sigdata slots: ${sigdata?.length ?? 0}, signed: ${signed}`)
  res.json({ signed })
})

export default router
