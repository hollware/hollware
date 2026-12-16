/** What the agents remember between runs: a few small values by key, some for a while only. */
export interface Memory {
  get(key: string): Promise<string | null>
  put(key: string, value: string, ttlSeconds?: number): Promise<void>
}

interface KvBinding {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
}

export function kvMemory(kv: KvBinding): Memory {
  return {
    get: (key) => kv.get(key),
    put: (key, value, ttlSeconds) =>
      kv.put(
        key,
        value,
        ttlSeconds === undefined ? undefined : { expirationTtl: Math.max(60, ttlSeconds) },
      ),
  }
}

export function partitioned(memory: Memory, prefix: string): Memory {
  return {
    get: (key) => memory.get(`${prefix}${key}`),
    put: (key, value, ttlSeconds) => memory.put(`${prefix}${key}`, value, ttlSeconds),
  }
}

export async function credentialOf(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest).slice(0, 12)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** Memory in a Map, for tests and for a single run. */
export function mapMemory(): Memory & { readonly values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    async get(key) {
      return values.get(key) ?? null
    },
    async put(key, value) {
      values.set(key, value)
    },
  }
}
