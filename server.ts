import 'dotenv/config'
import { loadPlatformConfig } from './lib/platformConfig'
import express from 'express'
import cors from 'cors'
import os from 'os'

import prepareRouter    from './routes/prepare'
import signRouter       from './routes/sign'
import signPrepareRouter from './routes/signPrepare'
import pollRouter       from './routes/poll'
import verifyRouter     from './routes/verify'
import statusRouter     from './routes/status'
import documentRouter   from './routes/document'
import messagesRouter   from './routes/messages'
import pushTokenRouter  from './routes/pushToken'
import recipientsRouter from './routes/recipients'
import configRouter     from './routes/config'
import documentInfoRouter from './routes/documentInfo'
import batchesRouter       from './routes/batches'
import healthRouter        from './routes/health'

async function start() {
  await loadPlatformConfig()

  const app  = express()
  const PORT = process.env.PORT || 4000

  app.use(cors({
    origin: process.env.WEBAPP_URL || 'http://localhost:3000',
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type'],
  }))

  app.use(express.json({ limit: '50mb' }))

  // Standard routes
  app.use('/api/prepare',       prepareRouter)
  app.use('/api/sign-prepare',  signPrepareRouter)
  app.use('/api/sign',          signRouter)
  app.use('/api/poll',          pollRouter)
  app.use('/api/verify',        verifyRouter)
  app.use('/api/status',        statusRouter)
  app.use('/api/document',      documentRouter)
  app.use('/api/messages',      messagesRouter)
  app.use('/api/push-token',    pushTokenRouter)
  app.use('/api/recipients',    recipientsRouter)
  app.use('/api/config',        configRouter)
  app.use('/api/document-info', documentInfoRouter)
  app.use('/api/batches',       batchesRouter)

  app.use('/health', healthRouter)

  // Platform-routed paths: /{module}/{action} → same handlers
  app.use('/:module/prepare',      prepareRouter)
  app.use('/:module/sign-prepare', signPrepareRouter)
  app.use('/:module/sign',         signRouter)
  app.use('/:module/poll',         pollRouter)

  app.listen(Number(PORT), '0.0.0.0', () => {
    const nets = os.networkInterfaces()
    const addresses: string[] = []
    for (const ifaces of Object.values(nets)) {
      for (const iface of ifaces ?? []) {
        if (iface.family === 'IPv4' && !iface.internal) addresses.push(iface.address)
      }
    }
    console.log('─'.repeat(52))
    console.log(`  Signing server started`)
    console.log(`  Local:    http://localhost:${PORT}`)
    addresses.forEach(ip => console.log(`  Network:  http://${ip}:${PORT}`))
    console.log('─'.repeat(52))
    testConnections()
  })
}

async function testConnections() {
  const uploadUrl = process.env.UPLOAD_SERVER_URL || 'http://localhost:9004'
  const socketUrl = process.env.SOCKET_SERVER_URL || ''

  // Test upload server
  try {
    const res = await fetch(uploadUrl, { method: 'HEAD', signal: AbortSignal.timeout(3000) })
    console.log(`[startup] Upload server (${uploadUrl}): REACHABLE (${res.status})`)
  } catch (err: any) {
    console.warn(`[startup] Upload server (${uploadUrl}): UNREACHABLE — ${err.message}`)
  }

  // Test socket server
  if (!socketUrl) {
    console.warn('[startup] Socket server: NOT CONFIGURED (set SOCKET_SERVER_URL in .env)')
    return
  }
  try {
    const res = await fetch(socketUrl, { method: 'HEAD', signal: AbortSignal.timeout(3000) })
    console.log(`[startup] Socket server (${socketUrl}): OK (${res.status})`)
  } catch (err: any) {
    console.warn(`[startup] Socket server (${socketUrl}): UNREACHABLE — ${err.message}`)
  }
}

start()
