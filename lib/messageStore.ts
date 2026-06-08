// import { callAppserver } from './platformConfig'

export interface SigningMessage {
  _id?: string
  docId: string
  pdfTitle: string
  recipientId: string
  status: 'pending' | 'signed'
  createdAt: Date
  signedAt?: Date
}

// export async function createMessage({
//   docId, pdfTitle, recipientId,
// }: { docId: string; pdfTitle: string; recipientId: string }): Promise<string> {
//   const result = await callAppserver('mongo/create', {
//     schemaname: 'signing_messages',
//     docId, pdfTitle, recipientId,
//     status:    'pending',
//     createdAt: new Date().toISOString(),
//   })
//   return result?._id ?? result?.objid ?? ''
// }

// export async function getMessages(recipientId: string): Promise<SigningMessage[]> {
//   const result = await callAppserver('mongo/list', {
//     schemaname: 'signing_messages',
//     filter:     { recipientId },
//     orderby:    'createdAt desc',
//   })
//   const list: any[] = Array.isArray(result) ? result : (result?.list ?? [])
//   return list as SigningMessage[]
// }

// export async function deleteMessage(id: string): Promise<void> {
//   await callAppserver('mongo/delete', {
//     schemaname: 'signing_messages',
//     filter:     { _id: id },
//   })
// }

// export async function updateMessageStatus(id: string, status: 'signed'): Promise<void> {
//   await callAppserver('mongo/update', {
//     schemaname: 'signing_messages',
//     filter:     { _id: id },
//     data:       { status, signedAt: new Date().toISOString() },
//   })
// }

// export async function updateMessageStatusByDoc(docId: string, recipientId: string): Promise<void> {
//   await callAppserver('mongo/update', {
//     schemaname: 'signing_messages',
//     filter:     { docId, recipientId, status: 'pending' },
//     data:       { status: 'signed', signedAt: new Date().toISOString() },
//     multi:      true,
//   })
// }
