import { Router, Request, Response } from 'express'

const router = Router()

const APPSERVER_URL    = process.env.APPSERVER_URL    || 'http://localhost:9101'
const APPSERVER_MODULE = process.env.APPSERVER_MODULE || 'dsign'
const APPSERVER_SCHEMA = process.env.APPSERVER_SCHEMA || 'testing'

// GET /api/system-docs
// Returns all file records with status "attached" from the appserver mongo list
router.get('/', async (req: Request, res: Response) => {
  try {
    const url = `${APPSERVER_URL}/api/localapi/appserver/${APPSERVER_MODULE}/mongo/list`

    console.log('[system-docs] fetching from:', url)
    const upstream = await fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        schemaname: APPSERVER_SCHEMA,
        filter:     { status: 'attached' },
        projection: { 
          _id: 1, 
          moudle: 1,
          fileds: 1,
          'data.title': 1, 
          status: 1 
        },
      }),
    })

    if (!upstream.ok) {
      const text = await upstream.text()
      console.error('[system-docs] upstream error:', upstream.status, text)
      return res.status(upstream.status).json({ message: `Appserver error: ${upstream.status}` })
    }

    const body = await upstream.json() as any
    console.log('[system-docs] raw response:', JSON.stringify(body))

    const files: any[] = Array.isArray(body) ? body : (body.list ?? body.data ?? body.files ?? [])
    res.json(files)
  } catch (err: any) {
    console.error('[system-docs] error:', err.message)
    res.status(500).json({ message: err.message ?? 'Internal Server Error' })
  }
})

export default router
