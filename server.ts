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
import certImportRouter    from './routes/certImport'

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
  app.use(express.static('public'))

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

  app.use('/health',           healthRouter)
  app.use('/api/cert-import',   certImportRouter)

  // Countdown timer — served as iframe in QR templates
  app.get('/api/countdown', (req, res) => {
    const expiresAt = req.query.expiresAt as string ?? ''
    res.setHeader('Content-Type', 'text/html')
    res.send(`<!DOCTYPE html>
<html><head><meta charset="UTF-8"/>
<style>
  *{box-sizing:border-box;margin:0;padding:0;}
  body{font-family:'Segoe UI',sans-serif;background:transparent;display:flex;align-items:center;justify-content:center;height:100vh;}
  .wrap{display:flex;align-items:center;gap:7px;padding:7px 14px;border-radius:8px;background:#fef3c7;border:1px solid #fcd34d;}
  .wrap.urgent{background:#fee2e2;border-color:#fca5a5;}
  svg{width:16px;height:16px;flex-shrink:0;}
  .time{font-size:13px;font-weight:700;color:#92400e;letter-spacing:0.04em;font-variant-numeric:tabular-nums;}
  .wrap.urgent .time{color:#b91c1c;}
  .label{font-size:11px;color:#92400e;font-weight:500;}
  .wrap.urgent .label{color:#b91c1c;}
</style></head>
<body>
<div class="wrap" id="wrap">
  <svg id="icon" viewBox="0 0 24 24" fill="none" stroke="#d97706" stroke-width="2">
    <circle cx="12" cy="12" r="9"/><path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 3"/>
  </svg>
  <span class="time" id="time">--:--</span>
  <span class="label" id="label">remaining</span>
</div>
<script>
  var raw=${JSON.stringify(expiresAt)},exp=raw?new Date(raw).getTime():NaN;
  function tick(){
    if(isNaN(exp)){setTimeout(tick,500);return;}
    var now=Date.now(),diff=Math.max(0,Math.floor((exp-now)/1000));
    var m=Math.floor(diff/60),s=diff%60;
    var wrap=document.getElementById('wrap'),icon=document.getElementById('icon');
    var time=document.getElementById('time'),lbl=document.getElementById('label');
    if(diff<=0){wrap.className='wrap urgent';time.textContent='00:00';lbl.textContent='QR expired';return;}
    if(diff<=60){wrap.className='wrap urgent';icon.setAttribute('stroke','#dc2626');}
    time.textContent=(m<10?'0':'')+m+':'+(s<10?'0':'')+s;
    setTimeout(tick,1000);
  }
  tick();
</script>
</body></html>`)
  })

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
  })
}

start()
