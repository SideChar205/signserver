// In-memory config — populated at startup from the platform server
const _config = { filedb: '', module: '', platformDb: '' }

// Cached URLs — fetched once from the platform server
let _fileserverUrl: string | null = null
let _appserverUrl:  string | null = null

export const getPlatformServerUri = () => process.env.PLATFORM_SERVER_URI ?? ''
export const getAccessKey         = () => process.env.PLATFORM_ACCESS_KEY ?? ''
export const getModule            = () => _config.module || 'dsign'
export const getFiledb            = () => _config.filedb || ''
export const getPlatformDb        = () => _config.platformDb || ''

export async function getFileserverUrl(): Promise<string> {
  if (_fileserverUrl) {
    console.log(`[platformConfig] getFileserverUrl (cached): ${_fileserverUrl}`)
    return _fileserverUrl
  }

  const base = getPlatformServerUri()
  if (!base) throw new Error('PLATFORM_SERVER_URI is not set')

  console.log(`[platformConfig] getFileserverUrl — fetching from: ${base}/servers/fileserver`)

  const res = await fetch(`${base}/servers/fileserver`, {
    headers: { 'x-access-key': getAccessKey() },
  })

  console.log(`[platformConfig] getFileserverUrl — response status: ${res.status}`)
  if (!res.ok) throw new Error(`Failed to resolve fileserver URL (${res.status})`)

  const data = await res.json() as { url?: string }
  if (!data?.url) throw new Error('fileserver URL not configured in servers collection')

  _fileserverUrl = data.url.replace(/\/$/, '')
  console.log(`[platformConfig] getFileserverUrl — resolved: ${_fileserverUrl}`)
  return _fileserverUrl
}

async function getAppserverUrl(): Promise<string> {
  if (_appserverUrl) return _appserverUrl

  const base = getPlatformServerUri()
  if (!base) throw new Error('PLATFORM_SERVER_URI is not set')

  console.log(`[platformConfig] getAppserverUrl — fetching from: ${base}/servers/appserver`)

  const res = await fetch(`${base}/servers/appserver`, {
    headers: { 'x-access-key': getAccessKey() },
  })

  console.log(`[platformConfig] getAppserverUrl — response status: ${res.status}`)
  if (!res.ok) throw new Error(`Failed to resolve appserver URL (${res.status})`)

  const data = await res.json() as { serverPath?: string; url?: string }
  const raw  = data?.serverPath || data?.url
  if (!raw) throw new Error('appserver URL not configured in servers collection')

  _appserverUrl = raw.replace(/\/$/, '')
  console.log(`[platformConfig] getAppserverUrl — resolved: ${_appserverUrl}`)
  return _appserverUrl
}

export async function callAppserver(action: string, body: Record<string, any>): Promise<any> {
  const base = await getAppserverUrl()
  const url  = `${base}/${getModule()}/${action}`
  console.log(`[platformConfig] callAppserver: ${url}`)

  const res  = await fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'x-access-key': getAccessKey() },
    body:    JSON.stringify(body),
  })

  const text = await res.text()
  console.log(`[platformConfig] callAppserver response [${res.status}]: ${text.slice(0, 200)}`)

  if (!res.ok) throw new Error(`Appserver ${action} failed (${res.status}): ${text}`)

  try { return JSON.parse(text) } catch { return text }
}

interface SigningServerConf {
  platformDb?: string
  filedb?:     string
  module?:     string
}

export async function loadPlatformConfig(): Promise<void> {
  const base = getPlatformServerUri()
  if (!base) {
    console.log('[platformConfig] PLATFORM_SERVER_URI not set — skipping')
    return
  }

  console.log(`[platformConfig] loading config from: ${base}/servers/signingserver`)

  try {
    const res = await fetch(`${base}/servers/signingserver`, {
      headers: { 'x-access-key': getAccessKey() },
    })

    console.log(`[platformConfig] loadPlatformConfig — response status: ${res.status}`)
    if (!res.ok) {
      console.warn(`[platformConfig] server returned ${res.status} — skipping`)
      return
    }

    const record = await res.json() as { conf?: SigningServerConf }
    const conf   = record?.conf
    if (!conf) {
      console.warn('[platformConfig] no conf block — skipping')
      return
    }

    if (conf.filedb)     { _config.filedb     = conf.filedb;     console.log(`[platformConfig] filedb     = ${conf.filedb}`) }
    if (conf.module)     { _config.module     = conf.module;     console.log(`[platformConfig] module     = ${conf.module}`) }
    if (conf.platformDb) { _config.platformDb = conf.platformDb; console.log(`[platformConfig] platformDb = ${conf.platformDb}`) }

    console.log('[platformConfig] config loaded successfully')
  } catch (err) {
    console.error('[platformConfig] Failed to reach platform server:', (err as Error).message)
  }
}
