import { Router, Request, Response } from 'express'
import { getSession, updateSession } from '../lib/sessions'
import { preparePdfForClientSigning } from '../lib/pdfSigner'

const router = Router()

router.post('/', async (req: Request, res: Response) => {
  const { token, certificatePem, chainPems, fullName, position, signatureImageBase64 } = req.body

  if (!token || !certificatePem) {
    return res.status(400).json({ error: 'token and certificatePem are required' })
  }

  const session = getSession(token)
  if (!session) return res.status(404).json({ error: 'Session not found or has expired' })
  if (session.status === 'signed') return res.status(409).json({ error: 'Document has already been signed' })

    console.log("token:", token)
    console.log("certificatePem:", certificatePem)
    console.log("chainPems:", chainPems)
    console.log("fullName:", fullName)
    console.log("position:", position)
    console.log("signatureImageBase64:", signatureImageBase64)
  try {
    const result = await preparePdfForClientSigning(
      session.docId, session.slotIndex, certificatePem,
      fullName, position, signatureImageBase64, chainPems,
      session.module, session.fileds,
    )

    updateSession(token, {
      prePreparedPdf:      result.prePreparedPdf,
      signedAttrsDer:      result.signedAttrsDer.toString('base64'),
      cmsDer:              result.cmsDer.toString('base64'),
      certPem:             certificatePem,
      signingTimestamp:    result.signingTimestamp,
      pendingSlotDataJson: result.pendingSlotDataJson,
      position:            position?.trim() || null,
    })

    res.json({ signedAttrsDer: result.signedAttrsDer.toString('base64') })
  } catch (err) {
    console.error('[sign-prepare]', (err as Error).message)
    res.status(500).json({ error: (err as Error).message })
  }
})

export default router
