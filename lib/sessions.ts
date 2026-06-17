import { v4 as uuidv4 } from 'uuid'

interface Session {
  docId: string
  docHash: string
  slotIndex: number
  qrCodeDataUrl: string | null
  createdAt: number
  status: 'pending' | 'signed'
  signature: string | null
  certificate: string | null
  prePreparedPdf: Buffer | null
  signedAttrsDer: string | null
  cmsDer: string | null
  certPem: string | null
  signingTimestamp: string | null
  pendingSlotDataJson: string | null
  position: string | null
  module: string | null
  fileds: string | null
}

const sessions = new Map<string, Session>()

export function createSession(
  docId: string,
  docHash: string,
  slotIndex: number,
  qrCodeDataUrl?: string,
  module_?: string,
  fileds_?: string,
): string {
  const token = uuidv4()
  sessions.set(token, {
    docId,
    docHash,
    slotIndex,
    qrCodeDataUrl: qrCodeDataUrl ?? null,
    createdAt: Date.now(),
    status: 'pending',
    signature: null,
    certificate: null,
    prePreparedPdf: null,
    signedAttrsDer: null,
    cmsDer: null,
    certPem: null,
    signingTimestamp: null,
    pendingSlotDataJson: null,
    position: null,
    module: module_ ?? null,
    fileds: fileds_ ?? null,
  })
  return token
}

export function getSession(token: string): Session | null {
  const s = sessions.get(token)
  if (!s) return null
  if (Date.now() - s.createdAt > 120_000) {
    sessions.delete(token)
    return null
  }
  return s
}

export function updateSession(token: string, updates: Partial<Session>): boolean {
  const s = sessions.get(token)
  if (!s) return false
  Object.assign(s, updates)
  return true
}

export { sessions }
