import { getDb } from './mongodb'

const COLLECTION = 'documents'

export async function savePushToken(recipientId: string, token: string): Promise<void> {
  const db = await getDb()
  await db.collection(COLLECTION).updateOne(
    { type: 'token', recipientId },
    { $set: { type: 'token', recipientId, token, updatedAt: new Date() } },
    { upsert: true },
  )
}

export async function getPushToken(recipientId: string): Promise<string | null> {
  const db = await getDb()
  const doc = await db.collection(COLLECTION).findOne({ type: 'token', recipientId })
  return doc?.token ?? null
}

export async function getAllRecipients(): Promise<string[]> {
  const db = await getDb()
  const docs = await db.collection(COLLECTION).find({ type: 'token' }).toArray()
  return docs.map((d) => d.recipientId as string).filter(Boolean)
}
