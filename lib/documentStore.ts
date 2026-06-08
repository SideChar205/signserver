// import { callAppserver } from './platformConfig'

const SCHEMA         = 'documents'
const BATCH_SCHEMA   = 'batches'

export const DOC_TYPES = [
  'Permit', 'Resolution', 'Ordinance', 'HR Document',
  'Contract', 'Memo', 'Certificate', 'Other',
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
  title: string
  type: 'pdf'
  fileid: string
  docType?: string
  module?: string
  fileds?: string
  signers: SignerEntry[]
}

export interface BatchRecord {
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

function genId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

function toList(result: any): any[] {
  return Array.isArray(result) ? result : (result?.list ?? result?.data ?? [])
}

// ── Documents ────────────────────────────────────────────────────────────────

export async function registerDocument(fileid: string, title: string): Promise<void> {
  // await callAppserver('mongo/upsert', {
  //   schemaname: SCHEMA,
  //   filter:     { fileid },
  //   data:       { title, type: 'pdf', fileid },
  // })
}

export async function addSignerToDocument({
  fileid, title, signer, role = 'approver', rawToken,
  docType, module, fileds, batchId, batchTitle,
}: {
  fileid: string; title: string; signer: string; role?: string
  rawToken: string; docType?: string; module?: string; fileds?: string
  batchId?: string; batchTitle?: string
}): Promise<string> {
  const signerId = genId()

  const entry: SignerEntry = {
    id:          signerId,
    recipientId: signer,
    signer,
    role,
    token:       stripExpoPrefix(rawToken),
    status:      'pending',
    createdAt:   new Date(),
    ...(batchId    ? { batchId }    : {}),
    ...(batchTitle ? { batchTitle } : {}),
  }

  // Upsert the document record
  // await callAppserver('mongo/upsert', {
  //   schemaname: SCHEMA,
  //   filter:     { fileid },
  //   data:       {
  //     title, type: 'pdf', fileid,
  //     ...(docType ? { docType } : {}),
  //     ...(module  ? { module }  : {}),
  //     ...(fileds  ? { fileds }  : {}),
  //   },
  // })

  // Fetch current doc, append signer, update
  // const result = await callAppserver('mongo/list', { schemaname: SCHEMA, filter: { fileid }, paging: { limit: 1 } })
  // const doc    = toList(result)[0]
  // const signers: SignerEntry[] = doc?.signers ?? []
  // signers.push(entry)

  // await callAppserver('mongo/update', {
  //   schemaname: SCHEMA,
  //   filter:     { fileid },
  //   data:       { signers },
  // })

  return signerId
}

export async function getSignerEntries(signer: string): Promise<
  Array<SignerEntry & { docId: string; pdfTitle: string; docType?: string; module?: string; fileds?: string }>
> {
  // const result = await callAppserver('mongo/list', {
  //   schemaname: SCHEMA,
  //   filter:     { 'signers.recipientId': signer },
  // })

  // const docs = toList(result)
  // const entries: Array<SignerEntry & { docId: string; pdfTitle: string; docType?: string; module?: string; fileds?: string }> = []

  // for (const doc of docs) {
  //   for (const s of (doc.signers ?? []) as SignerEntry[]) {
  //     if (s.recipientId === signer) {
  //       entries.push({ ...s, docId: doc.fileid, pdfTitle: doc.title, docType: doc.docType, module: doc.module, fileds: doc.fileds })
  //     }
  //   }
  // }

  // return entries.sort((a, b) => {
  //   const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0
  //   const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0
  //   return bTime - aTime
  // })

  return []
}

// ── Batch operations ─────────────────────────────────────────────────────────

export async function createBatch({ title, recipientId, messageIds, id }: {
  title: string; recipientId: string; messageIds: string[]; id?: string
}): Promise<string> {
  const batchId = id || genId()
  // await callAppserver('mongo/create', {
  //   schemaname:  BATCH_SCHEMA,
  //   id:          batchId,
  //   title,
  //   recipientId,
  //   messageIds,
  //   createdAt:   new Date().toISOString(),
  // })
  return batchId
}

export async function getBatchesForRecipient(recipientId: string): Promise<BatchRecord[]> {
//   const result = await callAppserver('mongo/list', {
//     schemaname: BATCH_SCHEMA,
//     filter:     { recipientId },
//     orderby:    'createdAt desc',
//   })
//   return toList(result) as BatchRecord[]
  return null as any
}

export async function backfillBatchId(messageIds: string[], batchId: string, batchTitle: string): Promise<void> {
//   const result = await callAppserver('mongo/list', {
//     schemaname: SCHEMA,
//     filter:     { 'signers.id': { $in: messageIds } },
//   })
//   const docs = toList(result)

//   for (const doc of docs) {
//     const signers: SignerEntry[] = (doc.signers ?? []).map((s: SignerEntry) =>
//       messageIds.includes(s.id) ? { ...s, batchId, batchTitle } : s,
//     )
//     await callAppserver('mongo/update', {
//       schemaname: SCHEMA,
//       filter:     { fileid: doc.fileid },
//       data:       { signers },
//     })
//   }
}

export async function addMessagesToBatch(batchId: string, messageIds: string[]): Promise<{ title: string } | null> {
//   const result = await callAppserver('mongo/list', {
//     schemaname: BATCH_SCHEMA,
//     filter:     { id: batchId },
//     paging:     { limit: 1 },
//   })
//   const batch = toList(result)[0]
//   if (!batch) return null

//   const existing: string[] = batch.messageIds ?? []
//   const merged = Array.from(new Set([...existing, ...messageIds]))

//   await callAppserver('mongo/update', {
//     schemaname: BATCH_SCHEMA,
//     filter:     { id: batchId },
//     data:       { messageIds: merged },
//   })

//   return { title: batch.title }
return [] as any
}

// ── Status updates ────────────────────────────────────────────────────────────

export async function updateSignerStatusById(signerId: string): Promise<void> {
//   const result = await callAppserver('mongo/list', {
//     schemaname: SCHEMA,
//     filter:     { 'signers.id': signerId },
//     paging:     { limit: 1 },
//   })
//   const doc = toList(result)[0]
//   if (!doc) return

//   const signers: SignerEntry[] = (doc.signers ?? []).map((s: SignerEntry) =>
//     s.id === signerId
//       ? { ...s, date: new Date().toISOString().split('T')[0], status: undefined, createdAt: undefined, signedAt: undefined }
//       : s,
//   )

//   await callAppserver('mongo/update', {
//     schemaname: SCHEMA,
//     filter:     { fileid: doc.fileid },
//     data:       { signers },
//   })
return [] as any
}

export async function updateSignerStatusByDoc(fileid: string, signer: string): Promise<void> {
  // const result = await callAppserver('mongo/list', {
  //   schemaname: SCHEMA,
  //   filter:     { fileid },
  //   paging:     { limit: 1 },
  // })
  // const doc = toList(result)[0]
  // if (!doc) return

  // const today = new Date().toISOString().split('T')[0]
  // const signers: SignerEntry[] = (doc.signers ?? []).map((s: SignerEntry) => {
  //   const matches = (s.signer === signer || s.recipientId === signer) && s.status === 'pending'
  //   return matches
  //     ? { ...s, date: today, status: undefined, createdAt: undefined, signedAt: undefined }
  //     : s
  // })

  // await callAppserver('mongo/update', {
  //   schemaname: SCHEMA,
  //   filter:     { fileid },
  //   data:       { signers },
  // })
}

export async function removeSignerEntry(signerId: string): Promise<void> {
  // const result = await callAppserver('mongo/list', {
  //   schemaname: SCHEMA,
  //   filter:     { 'signers.id': signerId },
  //   paging:     { limit: 1 },
  // })
  // const doc = toList(result)[0]
  // if (!doc) return

  // const signers: SignerEntry[] = (doc.signers ?? []).filter((s: SignerEntry) => s.id !== signerId)

  // await callAppserver('mongo/update', {
  //   schemaname: SCHEMA,
  //   filter:     { fileid: doc.fileid },
  //   data:       { signers },
  // })
}

export async function recordSigningDetails(
  fileid: string,
  signerCN: string,
  details: { fullName: string; position: string; slotLabel: string; docHash: string; timestamp: string },
): Promise<void> {
  console.log('[recordSigningDetails] fileid:', fileid, 'signerCN:', signerCN)

  // const result = await callAppserver('mongo/list', {
  //   schemaname: SCHEMA,
  //   filter:     { fileid },
  //   paging:     { limit: 1 },
  // })
  // const doc = toList(result)[0]

  // const today   = new Date(details.timestamp).toISOString().split('T')[0]
  // let   updated = false

  // let signers: SignerEntry[] = (doc?.signers ?? []).map((s: SignerEntry) => {
  //   const matches = (s.signer === signerCN || s.recipientId === signerCN) && s.status === 'pending'
  //   if (!matches) return s
  //   updated = true
  //   return {
  //     ...s,
  //     signer:    details.fullName,
  //     role:      details.slotLabel,
  //     date:      today,
  //     position:  details.position,
  //     docHash:   details.docHash,
  //     method:    'requested' as const,
  //     status:    undefined,
  //     createdAt: undefined,
  //     signedAt:  undefined,
  //     fullName:  undefined,
  //   }
  // })

  // if (!updated) {
  //   console.log('[recordSigningDetails] no pending signer matched — appending new entry')
  //   signers.push({
  //     id:       genId(),
  //     signer:   signerCN,
  //     role:     details.slotLabel,
  //     token:    '',
  //     method:   'direct',
  //     date:     today,
  //     position: details.position,
  //     docHash:  details.docHash,
  //   })
  // }

  // if (doc) {
  //   await callAppserver('mongo/update', {
  //     schemaname: SCHEMA,
  //     filter:     { fileid },
  //     data:       { signers },
  //   })
  //   console.log('[recordSigningDetails] updated, matched entry:', updated)
  // } else {
  //   await callAppserver('mongo/create', {
  //     schemaname: SCHEMA,
  //     fileid,
  //     title:      fileid,
  //     type:       'pdf',
  //     signers,
  //   })
  //   console.log('[recordSigningDetails] document not found — created new record')
  // }
}
