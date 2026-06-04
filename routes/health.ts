import { Router, Request, Response } from 'express'
import os from 'os'
import fs from 'fs'
import path from 'path'

const PDFS_DIR  = process.env.PDFS_DIR  || path.join(process.cwd(), 'pdfs')
const CERTS_DIR = process.env.CERTS_DIR || path.join(process.cwd(), 'certs')

const router = Router()

router.get('/', (_req: Request, res: Response) => {
  const nets = os.networkInterfaces()
  const addresses: string[] = []
  for (const ifaces of Object.values(nets)) {
    for (const iface of ifaces ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) addresses.push(iface.address)
    }
  }

  const checks = {
    pdfs_dir:  fs.existsSync(PDFS_DIR),
    certs_dir: fs.existsSync(CERTS_DIR),
    p12_configured: !!process.env.P12_PASSWORD,
    upload_server_configured: !!process.env.UPLOAD_SERVER_URL,
    socket_server_configured: !!process.env.SOCKET_SERVER_URL,
  }

  const allOk = Object.values(checks).every(Boolean)

  res.status(allOk ? 200 : 503).json({
    status: allOk ? 'ok' : 'degraded',
    uptime: Math.floor(process.uptime()),
    network: addresses,
    checks,
  })
})

export default router
