import Redis from 'ioredis'
import { getRedisConf } from './platformConfig'

let publisher: Redis | null = null

function getPublisher(): Redis {
  if (!publisher) {
    const conf = getRedisConf()
    publisher = new Redis(conf)
    publisher.on('error', (e) => console.error('[redis/publisher]', e.message))
  }
  return publisher
}

export async function publishCertImportDone(token: string): Promise<void> {
  const channel = `cert-import-${token}`
  const message = JSON.stringify({
    channel,
    event:   'done',
    payload: { token },
    ts:      Date.now(),
  })
  await getPublisher().publish(channel, message)
  console.log('[redis/publisher] published cert-import done for token:', token)
}

export async function publishSigningComplete(docId: string): Promise<void> {
  const message = JSON.stringify({
    channel: docId,
    event:   'signed',
    payload: { docId },
    ts:      Date.now(),
  })
  await getPublisher().publish(docId, message)
  console.log('[redis/publisher] published signed event for channel:', docId)
}
