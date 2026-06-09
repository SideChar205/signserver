// import { callAppserver } from './platformConfig'

const SCHEMA = 'push_tokens'

export async function savePushToken(recipientId: string, token: string): Promise<void> {
//   await callAppserver('mongo/upsert', {
//     schemaname: SCHEMA,
//     filter:     { recipientId },
//     data:       { recipientId, token, updatedAt: new Date().toISOString() },
//   })
}

export async function getPushToken(recipientId: string): Promise<string | null> {
//   const result = await callAppserver('mongo/list', {
//     schemaname: SCHEMA,
//     filter:     { recipientId },
//     paging:     { limit: 1 },
//   })
//   const list: any[] = Array.isArray(result) ? result : (result?.list ?? [])
//   return list[0]?.token ?? null
return [] as any
}

export async function getAllRecipients(): Promise<string[]> {
//   const result = await callAppserver('mongo/list', {
//     schemaname: SCHEMA,
//     filter:     {},
//   })
//   const list: any[] = Array.isArray(result) ? result : (result?.list ?? [])
//   return list.map((d: any) => d.recipientId as string).filter(Boolean)

return [] as any
}
