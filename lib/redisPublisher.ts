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
