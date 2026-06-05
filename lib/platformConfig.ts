const PLATFORM_SERVER_URI = process.env.PLATFORM_SERVER_URI
const ACCESS_KEY          = process.env.ACCESS_KEY ?? ''

interface SigningServerConf {
  plaftformDb?: string
  platformDb?:  string
  filedb?:      string
  module?:      string
}

interface ServerRecord {
  conf?: SigningServerConf
}

export async function loadPlatformConfig(): Promise<void> {
  if (!PLATFORM_SERVER_URI) {
    console.log('[platformConfig] PLATFORM_SERVER_URI not set — using .env values only')
    return
  }

  try {
    const res = await fetch(`${PLATFORM_SERVER_URI}/servers/signingserver`, {
      headers: { 'x-access-key': ACCESS_KEY },
    })
    if (!res.ok) {
      console.warn(`[platformConfig] platform server returned ${PLATFORM_SERVER_URI}`)
      console.warn(`[platformConfig] platform server returned ${res.status} — using .env values`)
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
  } catch (err) {
    console.error('[platformConfig] Failed to reach platform server:', (err as Error).message)
  }
}
