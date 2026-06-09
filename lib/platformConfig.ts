const PLATFORM_SERVER_URI = process.env.PLATFORM_SERVER_URI

interface SigningServerConf {
  plaftformDb?: string
  platformDb?:  string
  filedb?:      string
  module?:      string
}

interface ServerRecord {
  conf?: SigningServerConf
}

export interface RedisConf {
  host:      string
  port:      number
  password?: string
}

let redisConf: RedisConf | null = null

export function getRedisConf(): RedisConf {
  return redisConf ?? {
    host:     process.env.REDIS_HOST || 'localhost',
    port:     Number(process.env.REDIS_PORT ?? 6379),
    password: process.env.REDIS_PASSWORD || undefined,
  }
}

async function loadSigningServerConf(): Promise<void> {
  const res = await fetch(`${PLATFORM_SERVER_URI}/servers/signingserver`)
  if (!res.ok) {
    console.warn(`[platformConfig] signingserver config returned ${res.status} — using .env values`)
    return
  }

  const record = await res.json() as ServerRecord
  if (!record?.conf) {
    console.warn('[platformConfig] signingserver has no conf block — using .env values')
    return
  }

  const conf = record.conf

  // plaftformDb is a typo in the DB — support both spellings
  const mongoUri = conf.platformDb || conf.plaftformDb
  if (mongoUri) {
    process.env.MONGODB_URI = mongoUri
    console.log('[platformConfig] MONGODB_URI loaded from platform server')
  }

  if (conf.filedb) {
    process.env.UPLOAD_FILEDB = conf.filedb
    console.log(`[platformConfig] UPLOAD_FILEDB = ${conf.filedb}`)
  }

  if (conf.module) {
    process.env.UPLOAD_MODULE = conf.module
    console.log(`[platformConfig] UPLOAD_MODULE = ${conf.module}`)
  }
}

async function loadNotificationConf(): Promise<void> {
  const res = await fetch(`${PLATFORM_SERVER_URI}/servers/notification`)
  if (!res.ok) {
    console.warn(`[platformConfig] notification config returned ${res.status} — using .env values for Redis`)
    return
  }

  const record = await res.json() as { type?: string; conf?: any }
  if (record?.type !== 'redis' || !record.conf) {
    console.warn('[platformConfig] servers/notification is not type=redis — using .env values for Redis')
    return
  }

  redisConf = {
    host:     record.conf.host     ?? 'localhost',
    port:     Number(record.conf.port ?? 6379),
    password: record.conf.password || undefined,
  }
  console.log(`[platformConfig] Redis config loaded from platform server (${redisConf.host}:${redisConf.port})`)
}

export async function loadPlatformConfig(): Promise<void> {
  if (!PLATFORM_SERVER_URI) {
    console.log('[platformConfig] PLATFORM_SERVER_URI not set — using .env values only')
    return
  }

  try {
    await Promise.all([
      loadSigningServerConf(),
      loadNotificationConf(),
    ])
  } catch (err) {
    console.error('[platformConfig] Failed to reach platform server:', (err as Error).message)
  }
}
