// In-memory config — populated at startup from the platform server
const _config = { filedb: "", module: "", platformDb: "", signingServerUrl: "" };

export interface RedisConf {
  host: string;
  port: number;
  password?: string;
}

let _redisConf: RedisConf | null = null;

export const getRedisConf = (): RedisConf =>
  _redisConf ?? {
    host: process.env.REDIS_HOST || "localhost",
    port: Number(process.env.REDIS_PORT ?? 6379),
    password: process.env.REDIS_PASSWORD || undefined,
  };

// Cached URLs — fetched once from the platform server
let _fileserverUrl: string | null = null;

export const getPlatformServerUri = () => {
  const v = process.env.PLATFORM_SERVER_URI ?? "";
  console.log(`[platformConfig] getPlatformServerUri = ${v}`);
  return v;
};

export const getAccessKey = () => {
  const v = process.env.PLATFORM_ACCESS_KEY ?? "";
  console.log(`[platformConfig] getAccessKey = ${v ? "***" : "(empty)"}`);
  return v;
};

export const getModule = () => {
  const v = _config.module || "dsign";
  console.log(`[platformConfig] getModule = ${v}`);
  return v;
};

export const getFiledb = () => {
  const v = _config.filedb || "";
  console.log(`[platformConfig] getFiledb = ${v}`);
  return v;
};

export const getPlatformDb = () => {
  const v = _config.platformDb || "";
  console.log(`[platformConfig] getPlatformDb = ${v ? v : "(empty)"}`);
  return v;
};

export const getSigningServerUrl = () => {
  const v = _config.signingServerUrl || process.env.SERVER_URL;
  console.log(`[platformConfig] getSigningServerUrl = ${v}`);
  return v;
};

export async function getFileserverUrl(): Promise<string> {
  if (_fileserverUrl) {
    console.log(`[platformConfig] getFileserverUrl (cached) = ${_fileserverUrl}`);
    return _fileserverUrl;
  }

  const base = process.env.PLATFORM_SERVER_URI ?? "";
  if (!base) throw new Error("PLATFORM_SERVER_URI is not set");

  console.log(`[platformConfig] getFileserverUrl — fetching from: ${base}/servers/fileserver`);

  const res = await fetch(`${base}/servers/fileserver`, {
    headers: { "x-access-key": process.env.PLATFORM_ACCESS_KEY ?? "" },
  });

  console.log(`[platformConfig] getFileserverUrl — response status: ${res.status}`);
  if (!res.ok) throw new Error(`Failed to resolve fileserver URL (${res.status})`);

  const data = (await res.json()) as { url?: string; [key: string]: any };
  console.log(`[platformConfig] fileserver record = ${JSON.stringify(data, null, 2)}`);

  if (!data?.url) throw new Error("fileserver URL not configured in servers collection");

  _fileserverUrl = data.url.replace(/\/$/, "");
  console.log(`[platformConfig] getFileserverUrl — resolved = ${_fileserverUrl}`);
  return _fileserverUrl;
}

interface SigningServerConf {
  platformDb?: string;
  plaftformDb?: string; // typo in DB — support both spellings
  filedb?: string;
  module?: string;
}

export async function fetchDocumentSigdata(docId: string): Promise<any[] | null> {
  const base = process.env.PLATFORM_SERVER_URI ?? "";
  const key  = process.env.PLATFORM_ACCESS_KEY ?? "";
  if (!base) return null;
  try {
    const action     = `${getModule()}/mongo/read`;
    const resolveRes = await fetch(`${base}/server/apis/${action}`, { headers: { "x-access-key": key } });
    if (!resolveRes.ok) return null;
    const { url, method } = (await resolveRes.json()) as { url: string; method?: string };
    if (!url) return null;
    const res = await fetch(url, {
      method: (method ?? "POST").toUpperCase(),
      headers: { "Content-Type": "application/json", "x-access-key": key },
      body: JSON.stringify({ schemaname: getFiledb(), filter: { _id: docId }, projection: { sigdata: 1 } }),
    });
    if (!res.ok) return null;
    const doc = await res.json();
    return doc?.sigdata ?? null;
  } catch {
    return null;
  }
}

export async function loadPlatformConfig(): Promise<void> {
  const base = process.env.PLATFORM_SERVER_URI ?? "";
  if (!base) {
    console.log("[platformConfig] PLATFORM_SERVER_URI not set — skipping");
    return;
  }

  console.log(`[platformConfig] loading config from: ${base}/servers/signingserver`);

  try {
    const res = await fetch(`${base}/servers/signingserver`, {
      headers: { "x-access-key": process.env.PLATFORM_ACCESS_KEY ?? "" },
    });

    console.log(`[platformConfig] loadPlatformConfig — response status: ${res.status}`);
    if (!res.ok) {
      console.warn(`[platformConfig] server returned ${res.status} — skipping`);
      return;
    }

    const record = (await res.json()) as { conf?: SigningServerConf; url?: string };
    console.log(`[platformConfig] full server record = ${JSON.stringify(record, null, 2)}`);

    if (record?.url) {
      _config.signingServerUrl = record.url.replace(/\/$/, "");
      console.log(`[platformConfig] signingServerUrl = ${_config.signingServerUrl}`);
    }

    const conf = record?.conf;
    if (!conf) {
      console.warn("[platformConfig] no conf block — skipping");
      return;
    }

    console.log(`[platformConfig] conf block = ${JSON.stringify(conf, null, 2)}`);

    if (conf.filedb) {
      _config.filedb = conf.filedb;
      console.log(`[platformConfig] filedb     = ${_config.filedb}`);
    }
    if (conf.module) {
      _config.module = conf.module;
      console.log(`[platformConfig] module     = ${_config.module}`);
    }
    if (conf.platformDb || conf.plaftformDb) {
      _config.platformDb = conf.platformDb || conf.plaftformDb || "";
      console.log(`[platformConfig] platformDb = ${_config.platformDb}`);
    }

    console.log("[platformConfig] config loaded successfully ✓");
  } catch (err) {
    console.error("[platformConfig] Failed to reach platform server:", (err as Error).message);
  }

  // Load Redis config from servers/notification
  try {
    const notifRes = await fetch(`${base}/servers/notification`, {
      headers: { "x-access-key": process.env.PLATFORM_ACCESS_KEY ?? "" },
    });
    if (notifRes.ok) {
      const notif = (await notifRes.json()) as { type?: string; conf?: any };
      if (notif?.type === "redis" && notif.conf) {
        _redisConf = {
          host: notif.conf.host ?? "localhost",
          port: Number(notif.conf.port ?? 6379),
          password: notif.conf.password || undefined,
        };
        console.log(`[platformConfig] Redis config loaded (${_redisConf.host}:${_redisConf.port})`);
      }
    }
  } catch (err) {
    console.warn("[platformConfig] Could not load Redis config:", (err as Error).message);
  }
}
