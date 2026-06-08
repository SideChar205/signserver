// import { callAppserver } from './platformConfig'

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
    // await callAppserver('mongo/create', {
    //   schemaname: 'signing_logs',
    //   ...entry,
    //   createdAt: new Date(entry.timestamp).toISOString(),
    // })
  } catch (err) {
    console.error('[signingLog] Failed to write log entry:', (err as Error).message)
  }
}
