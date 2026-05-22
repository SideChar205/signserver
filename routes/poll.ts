import { Router, Request, Response } from 'express'
import { getSession } from '../lib/sessions'
import { pendingPolls } from '../lib/pendingPolls'

const router = Router()

router.get('/', async (req: Request, res: Response) => {
  const token = req.query.token as string | undefined
  if (!token) return res.status(400).json({ error: 'token query parameter is required' })

  const session = getSession(token)
  if (!session) return res.json({ status: 'expired' })
  if (session.status === 'signed') return res.json({ status: 'signed', docId: session.docId })

  const result = await new Promise<{ status: string; docId?: string }>((resolve) => {
    pendingPolls.set(token, resolve)
    setTimeout(() => {
      if (pendingPolls.has(token)) {
        pendingPolls.delete(token)
        resolve({ status: 'pending' })
      }
    }, 30_000)
  })

  res.json(result)
})

export default router
