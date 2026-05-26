import { ObjectId } from 'mongodb'
import { getDb } from './mongodb'

const COLLECTION        = 'documents'
const BATCHES_COLLECTION = 'batches'

export const DOC_TYPES = [
  'Permit',
  'Resolution',
  'Ordinance',
  'HR Document',
  'Contract',
  'Memo',
  'Certificate',
  'Other',
] as const
export type DocType = typeof DOC_TYPES[number]

export interface SignerEntry {
  id: string
  recipientId?: string
  signer: string
  date?: string
  device?: string
  role: string
  token: string
  method?: 'direct' | 'requested'
  status?: 'pending' | 'signed'
  createdAt?: Date
  position?: string
  docHash?: string
  batchId?: string
  batchTitle?: string
}

export interface DocumentRecord {
  _id?: ObjectId
  title: string
  type: 'pdf'
  fileid: string
  docType?: string
  module?: string
  fileds?: string
  signers: SignerEntry[]
}

export interface BatchRecord {
  _id?: ObjectId
  id: string
  title: string
  recipientId: string
  messageIds: string[]
  createdAt: Date
}

function stripExpoPrefix(token: string): string {
  return token.replace(/^ExponentPushToken/, '')
}

export function restoreExpoPrefix(token: string): string {
  return `ExponentPushToken${token}`
}

export async function registerDocument(fileid: string, title: string): Promise<void> {
  const db = await getDb()
  await db.collection(COLLECTION).updateOne(
    { fileid },
    { $setOnInsert: { title, type: 'pdf', fileid } },
    { upsert: true },
  )
}

export async function addSignerToDocument({
  fileid,
  title,
  signer,
  role = 'approver',
  rawToken,
  docType,
  module,
  fileds,
  batchId,
  batchTitle,
}: {
  fileid: string
  title: string
  signer: string
  role?: string
  rawToken: string
  docType?: string
  module?: string
  fileds?: string
  batchId?: string
  batchTitle?: string
}): Promise<string> {
  const db = await getDb()
  const signerId = new ObjectId().toString()

  const entry: SignerEntry = {
    id: signerId,
    recipientId: signer,
    signer,
    role,
    token: stripExpoPrefix(rawToken),
    status: 'pending',
    createdAt: new Date(),
    ...(batchId    ? { batchId }    : {}),
    ...(batchTitle ? { batchTitle } : {}),
  }

  await db.collection(COLLECTION).updateOne(
    { fileid },
    { $setOnInsert: { title, type: 'pdf', fileid, ...(docType ? { docType } : {}), ...(module ? { module } : {}), ...(fileds ? { fileds } : {}) } },
    { upsert: true },
  )

  // Update docType/module/fileds if provided and not already set
  if (docType) {
    await db.collection(COLLECTION).updateOne(
      { fileid, docType: { $exists: false } },
      { $set: { docType } },
    )
  }
  if (module) {
    await db.collection(COLLECTION).updateOne(
      { fileid, module: { $exists: false } },
      { $set: { module } },
    )
  }
  if (fileds) {
    await db.collection(COLLECTION).updateOne(
      { fileid, fileds: { $exists: false } },
      { $set: { fileds } },
    )
  }

  await db.collection(COLLECTION).updateOne(
    { fileid },
    { $push: { signers: entry } } as any,
  )

  return signerId
}

export async function getSignerEntries(signer: string): Promise<
  Array<SignerEntry & { docId: string; pdfTitle: string; docType?: string; module?: string; fileds?: string }>
> {
  const db = await getDb()
  const docs = await db
    .collection(COLLECTION)
    .find({ 'signers.recipientId': signer })
    .toArray()

  const result: Array<SignerEntry & { docId: string; pdfTitle: string; docType?: string; module?: string; fileds?: string }> = []

  for (const doc of docs) {
    for (const s of (doc.signers ?? []) as SignerEntry[]) {
      if (s.recipientId === signer) {
        result.push({ ...s, docId: doc.fileid, pdfTitle: doc.title, docType: doc.docType, module: doc.module, fileds: doc.fileds })
      }
    }
  }

  result.sort((a, b) => {
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0
    return bTime - aTime
  })
  return result
}

// ── Batch operations ────────────────────────────────────────────────

export async function createBatch({
  title,
  recipientId,
  messageIds,
  id,
}: {
  title: string
  recipientId: string
  messageIds: string[]
  id?: string
}): Promise<string> {
  const db      = await getDb()
  const batchId = id || new ObjectId().toString()
  await db.collection(BATCHES_COLLECTION).insertOne({
    id:          batchId,
    title,
    recipientId,
    messageIds,
    createdAt:   new Date(),
  })
  return batchId
}

export async function getBatchesForRecipient(recipientId: string): Promise<BatchRecord[]> {
  const db = await getDb()
  const rows = await db
    .collection(BATCHES_COLLECTION)
    .find({ recipientId })
    .sort({ createdAt: -1 })
    .toArray()
  return rows as unknown as BatchRecord[]
}

// ── Status updates (unchanged) ───────────────────────────────────

export async function updateSignerStatusById(signerId: string): Promise<void> {
  const db = await getDb()
  await db.collection(COLLECTION).updateOne(
    { 'signers.id': signerId },
    {
      $set:   { 'signers.$.date': new Date().toISOString().split('T')[0] },
      $unset: { 'signers.$.status': '', 'signers.$.createdAt': '', 'signers.$.signedAt': '' },
    },
  )
}

export async function updateSignerStatusByDoc(fileid: string, signer: string): Promise<void> {
  const db = await getDb()
  await db.collection(COLLECTION).updateMany(
    { fileid, signers: { $exists: true } },
    {
      $set:   { 'signers.$[elem].date': new Date().toISOString().split('T')[0] },
      $unset: {
        'signers.$[elem].status':    '',
        'signers.$[elem].createdAt': '',
        'signers.$[elem].signedAt':  '',
      },
    },
    { arrayFilters: [{ $or: [{ 'elem.signer': signer }, { 'elem.recipientId': signer }], 'elem.status': 'pending' }] },
  )
}

export async function removeSignerEntry(signerId: string): Promise<void> {
  const db = await getDb()
  await db.collection(COLLECTION).updateOne(
    { 'signers.id': signerId },
    { $pull: { signers: { id: signerId } } } as any,
  )
}

export async function recordSigningDetails(
  fileid: string,
  signerCN: string,
  details: {
    fullName: string
    position: string
    slotLabel: string
    docHash: string
    timestamp: string
  },
): Promise<void> {
  const db = await getDb()
  console.log('[recordSigningDetails] fileid:', fileid, 'signerCN:', signerCN)

  const result = await db.collection(COLLECTION).updateMany(
    { fileid, signers: { $exists: true } },
    {
      $set: {
        'signers.$[elem].signer':   details.fullName,
        'signers.$[elem].role':     details.slotLabel,
        'signers.$[elem].date':     new Date(details.timestamp).toISOString().split('T')[0],
        'signers.$[elem].position': details.position,
        'signers.$[elem].docHash':  details.docHash,
        'signers.$[elem].method':   'requested',
      },
      $unset: {
        'signers.$[elem].status':    '',
        'signers.$[elem].createdAt': '',
        'signers.$[elem].signedAt':  '',
        'signers.$[elem].fullName':  '',
      },
    },
    { arrayFilters: [{ $or: [{ 'elem.signer': signerCN }, { 'elem.recipientId': signerCN }], 'elem.status': 'pending' }] },
  )

  console.log('[recordSigningDetails] updateMany — matched:', result.matchedCount, 'modified:', result.modifiedCount)

  if (result.modifiedCount === 0) {
    await db.collection(COLLECTION).updateOne(
      { fileid },
      {
        $push: {
          signers: {
            id:       new ObjectId().toString(),
            signer:   signerCN,
            role:     details.slotLabel,
            token:    '',
            method:   'direct',
            date:     new Date(details.timestamp).toISOString().split('T')[0],
            position: details.position,
            docHash:  details.docHash,
          },
        },
      } as any,
    )
  }
}
