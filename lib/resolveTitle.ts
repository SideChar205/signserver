const UPLOAD_SERVER_URL = process.env.UPLOAD_SERVER_URL || 'http://localhost:9004'
const UPLOAD_ACCESS_KEY = process.env.UPLOAD_SERVER_ACCESS_KEY || ''
const UPLOAD_MODULE     = process.env.UPLOAD_MODULE || 'pdfviewer'
const UPLOAD_FILEDB     = process.env.UPLOAD_FILEDB || 'filedb'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Returns true when `s` looks like a raw UUID (no human-readable title). */
export function looksLikeUuid(s: string): boolean {
  return UUID_RE.test(s.trim())
}

/**
 * Tries to resolve a human-readable filename for `docId` from the upload server.
 * Falls back to `fallback` (defaults to `docId`) when neither endpoint works.
 */
export async function resolveTitle(docId: string, fallback?: string): Promise<string> {
  const fb = fallback ?? docId
  const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, '')

  try {
    // 1) JSON metadata endpoint
    const metaRes = await fetch(`${UPLOAD_SERVER_URL}/module/fileds/${UPLOAD_MODULE}/${UPLOAD_FILEDB}/${safeId}`, {
      headers: { 'x-access-key': UPLOAD_ACCESS_KEY, Accept: 'application/json' },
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
    // 2) Binary download — read Content-Disposition header only (don't buffer the body)
    const binRes = await fetch(`${UPLOAD_SERVER_URL}/file/${UPLOAD_MODULE}/${UPLOAD_FILEDB}/${safeId}`, {
      method: 'HEAD',
      headers: { 'x-access-key': UPLOAD_ACCESS_KEY },
    })
    if (binRes.ok) {
      const disp  = binRes.headers.get('content-disposition') || ''
      const match = disp.match(/filename[^;=\n]*=["']?([^"';\n]+)["']?/)
      if (match?.[1]) return match[1].trim()
    }
  } catch { /* fall through */ }

  try {
    // 3) GET fallback (some servers don't support HEAD)
    const binRes = await fetch(`${UPLOAD_SERVER_URL}/file/${UPLOAD_MODULE}/${UPLOAD_FILEDB}/${safeId}`, {
      headers: { 'x-access-key': UPLOAD_ACCESS_KEY },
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

  return fb
}
