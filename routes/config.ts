import { Router, Request, Response } from 'express'
import { SIGNATURE_SLOTS } from '../lib/pdfSigner'

const router = Router()

router.get('/', (_req: Request, res: Response) => {
  res.json({ totalSlots: SIGNATURE_SLOTS.length })
})

export default router
