import { Router, Request, Response } from 'express'
import { resolveTitle } from '../lib/resolveTitle'

const router = Router()

router.get('/', async (req: Request, res: Response) => {
  const docId = req.query.docId as string | undefined
  if (!docId) return res.status(400).json({ error: 'docId is required' })

  const originalName = await resolveTitle(docId)
  res.json({ originalName })
})

export default router
