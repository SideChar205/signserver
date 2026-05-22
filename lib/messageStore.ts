import { ObjectId } from 'mongodb'
import { getDb } from './mongodb'

export interface SigningMessage {
  _id?: string
  docId: string
  pdfTitle: string
  recipientId: string
  status: 'pending' | 'signed'
  createdAt: Date
  signedAt?: Date
}

export async function createMessage({
  docId,
  pdfTitle,
  recipientId,
}: {
  docId: string
  pdfTitle: string
  recipientId: string
}): Promise<string> {
  const db = await getDb()
  const result = await db.collection('signing_messages').insertOne({
    docId,
    pdfTitle,
    recipientId,
    status: 'pending',
    createdAt: new Date(),
  })
  return result.insertedId.toString()
}

export async function getMessages(recipientId: string): Promise<SigningMessage[]> {
  const db = await getDb()
  const docs = await db
    .collection('signing_messages')
    .find({ recipientId })
    .sort({ createdAt: -1 })
    .toArray()
  return docs.map((doc) => ({ ...doc, _id: doc._id.toString() })) as SigningMessage[]
}

export async function deleteMessage(id: string): Promise<void> {
  const db = await getDb()
  await db.collection('signing_messages').deleteOne({ _id: new ObjectId(id) })
}

export async function updateMessageStatus(id: string, status: 'signed'): Promise<void> {
  const db = await getDb()
  await db.collection('signing_messages').updateOne(
    { _id: new ObjectId(id) },
    { $set: { status, signedAt: new Date() } },
  )
}

export async function updateMessageStatusByDoc(docId: string, recipientId: string): Promise<void> {
  const db = await getDb()
  await db.collection('signing_messages').updateMany(
    { docId, recipientId, status: 'pending' },
    { $set: { status: 'signed', signedAt: new Date() } },
  )
}
