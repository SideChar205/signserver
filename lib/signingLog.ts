import { getDb } from './mongodb'

export interface SigningLogEntry {
  pdfTitle: string
  slotLabel: string
  fullName: string
  position: string
  timestamp: string
  docHash: string
}

export async function logSigningEvent(entry: SigningLogEntry): Promise<void> {
  try {
    const db = await getDb()
    await db.collection('signing_logs').insertOne({
      ...entry,
      createdAt: new Date(entry.timestamp),
    })
  } catch (err) {
    console.error('[signingLog] Failed to write log entry:', (err as Error).message)
  }
}
