import { Router, Request, Response } from 'express'
import { savePushToken } from '../lib/pushTokenStore'

const router = Router()

router.post('/', async (req: Request, res: Response) => {
  const { recipientId, token } = req.body
  if (!recipientId || !token) return res.status(400).json({ error: 'recipientId and token are required' })

  try {
    await savePushToken(recipientId, token)
    res.json({ ok: true })
  } catch (error) {
    console.error('[push-token POST]', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

export default router
