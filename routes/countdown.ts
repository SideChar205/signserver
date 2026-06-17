import { Router, Request, Response } from 'express'

const router = Router()

router.get('/', (req: Request, res: Response) => {
  const expiresAt = (req.query.expiresAt as string) ?? ''
  res.setHeader('Content-Type', 'text/html')
  res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: 'Segoe UI', sans-serif;
      background: transparent;
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100vh;
    }

    .wrap {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 7px 14px;
      border-radius: 8px;
      background: #fef3c7;
      border: 1px solid #fcd34d;
    }
    .wrap.urgent { background: #fee2e2; border-color: #fca5a5; }

    svg { width: 16px; height: 16px; flex-shrink: 0; }

    .time {
      font-size: 13px;
      font-weight: 700;
      color: #92400e;
      letter-spacing: 0.04em;
      font-variant-numeric: tabular-nums;
    }
    .wrap.urgent .time { color: #b91c1c; }

    .label { font-size: 11px; color: #92400e; font-weight: 500; }
    .wrap.urgent .label { color: #b91c1c; }
  </style>
</head>
<body>
  <div class="wrap" id="wrap">
    <svg id="icon" viewBox="0 0 24 24" fill="none" stroke="#d97706" stroke-width="2">
      <circle cx="12" cy="12" r="9"/>
      <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 3"/>
    </svg>
    <span class="time" id="time">--:--</span>
    <span class="label" id="label">remaining</span>
  </div>

  <script>
    var exp = ${JSON.stringify(expiresAt)} ? new Date(${JSON.stringify(expiresAt)}).getTime() : NaN;

    function pad(n) { return n < 10 ? '0' + n : '' + n; }

    function tick() {
      if (isNaN(exp)) { setTimeout(tick, 500); return; }

      var diff = Math.max(0, Math.floor((exp - Date.now()) / 1000));
      var wrap = document.getElementById('wrap');
      var icon = document.getElementById('icon');
      var time = document.getElementById('time');
      var lbl  = document.getElementById('label');

      if (diff <= 0) {
        wrap.className = 'wrap urgent';
        time.textContent = '00:00';
        lbl.textContent  = 'QR expired';
        return;
      }

      if (diff <= 60) {
        wrap.className = 'wrap urgent';
        icon.setAttribute('stroke', '#dc2626');
      }

      time.textContent = pad(Math.floor(diff / 60)) + ':' + pad(diff % 60);
      setTimeout(tick, 1000);
    }

    tick();
  </script>
</body>
</html>`)
})

export default router
