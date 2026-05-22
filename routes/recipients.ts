import { Router, Request, Response } from 'express'
import { getAllRecipients } from '../lib/pushTokenStore'

const router = Router()

router.get('/', async (_req: Request, res: Response) => {
  try {
    res.json(await getAllRecipients())
  } catch (error) {
    res.status(500).json({ error: (error as Error).message })
  }
})

export default router
