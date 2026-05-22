import { Router, Request, Response } from 'express'
import { verifySignature } from '../lib/pdfSigner'

const router = Router()

router.get('/', async (req: Request, res: Response) => {
  const docId = req.query.docId as string | undefined
  if (!docId) return res.status(400).json({ error: 'docId is required' })
  try {
    res.json(await verifySignature(docId))
  } catch (e) {
    res.status(500).json({ error: (e as Error).message })
  }
})

export default router
