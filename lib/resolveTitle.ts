import { getFileserverUrl, getModule, getFiledb, getAccessKey } from './platformConfig'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function looksLikeUuid(s: string): boolean {
  return UUID_RE.test(s.trim())
}

export async function resolveTitle(docId: string, fallback?: string): Promise<string> {
  const fb     = fallback ?? docId
  const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, '')

  try {
    const base = await getFileserverUrl()
    const mod  = getModule()
    const fld  = getFiledb()
    const key  = getAccessKey()

    try {
      const metaRes = await fetch(`${base}/module/fileds/${mod}/${fld}/${safeId}`, {
        headers: { 'x-access-key': key, Accept: 'application/json' },
      })
      if (metaRes.ok) {
        const ct = metaRes.headers.get('content-type') || ''
        if (ct.includes('application/json')) {
          const data = await metaRes.json() as Record<string, unknown>
          const name = (data.originalName || data.filename || data.name || data.title) as string | undefined
          if (name) return name
        }
      }
    } catch { /* fall through */ }

    try {
      const binRes = await fetch(`${base}/file/${mod}/${fld}/${safeId}`, {
        method: 'HEAD',
        headers: { 'x-access-key': key },
      })
      if (binRes.ok) {
        const disp  = binRes.headers.get('content-disposition') || ''
        const match = disp.match(/filename[^;=\n]*=["']?([^"';\n]+)["']?/)
        if (match?.[1]) return match[1].trim()
      }
    } catch { /* fall through */ }

    try {
      const binRes = await fetch(`${base}/file/${mod}/${fld}/${safeId}`, {
        headers: { 'x-access-key': key },
      })
      if (binRes.ok) {
        const disp  = binRes.headers.get('content-disposition') || ''
        const match = disp.match(/filename[^;=\n]*=["']?([^"';\n]+)["']?/)
        if (match?.[1]) {
          await binRes.body?.cancel().catch(() => {})
          return match[1].trim()
        }
        await binRes.body?.cancel().catch(() => {})
      }
    } catch { /* fall through */ }
  } catch { /* fileserver URL resolution failed */ }

  return fb
}
