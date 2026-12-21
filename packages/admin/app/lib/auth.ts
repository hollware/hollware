import type { Messages } from '../i18n/en.ts'
import { challengeOf, randomValue } from './pkce.ts'

export interface AdminConfig {
  readonly issuer: string
  readonly clientId: string
  readonly redirectUri: string
  readonly resource: string
  readonly scope: string
}

interface Tokens {
  readonly access: string
  readonly refresh: string | null
  readonly expiresAt: number
}

interface Pending {
  readonly verifier: string
  readonly state: string
  readonly returnTo: string
  readonly site: string | null
}

export interface AuthDeps {
  readonly fetch: typeof fetch
  readonly navigate: (url: string) => void
  readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  readonly now: () => number
  readonly wait: (ms: number) => Promise<void>
  readonly text: () => Messages['auth']
}

const PENDING = 'hollware:sign-in'
const SITE = 'hollware:site'

const SIGN_OUT = '/authorize/signout'

const MARGIN_MS = 60_000

const WEIGHT = { signIn: 1, switch: 2, out: 3 } as const

export class SignInError extends Error {
  override readonly name = 'SignInError'
}

export function createAuth(deps: AuthDeps) {
  let config: Promise<AdminConfig> | null = null
  let tokens: Tokens | null = null
  let refreshing: Promise<string | null> | null = null
  let cancelRetry: (() => void) | undefined
  let leaving: { readonly weight: number } | null = null
  const { text } = deps

  const loadConfig = (): Promise<AdminConfig> => {
    config ??= deps
      .fetch('/admin/config.json')
      .then(async (response) => {
        if (!response.ok) throw new SignInError(text().noSettings(response.status))
        return (await response.json()) as AdminConfig
      })
      .catch((error: unknown) => {
        config = null
        throw error instanceof SignInError ? error : new SignInError(text().unavailable)
      })
    return config
  }

  const keep = (answer: {
    access_token: string
    refresh_token?: string
    expires_in?: number
  }): string => {
    tokens = {
      access: answer.access_token,
      refresh: answer.refresh_token ?? null,
      expiresAt: deps.now() + (answer.expires_in ?? 3600) * 1000,
    }
    return tokens.access
  }

  const exchange = async (
    body: Record<string, string>,
    retry?: Promise<void>,
  ): Promise<{ access_token: string; refresh_token?: string; expires_in?: number } | null> => {
    const settings = await loadConfig()
    const response = await deps.fetch('/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({
        ...body,
        client_id: settings.clientId,
        resource: settings.resource,
      }),
    })
    if (response.status === 429) throw new SignInError(text().tooMany)
    const renewing = body['grant_type'] === 'refresh_token' && response.status >= 500
    if (renewing && retry) {
      const after = response.headers.get('retry-after') ?? ''
      const delay = /^\d+$/.test(after)
        ? Number(after) * 1000
        : after.endsWith('GMT')
          ? Date.parse(after) - deps.now()
          : 1000
      await Promise.race([
        deps.wait(Number.isNaN(delay) ? 1000 : Math.max(0, Math.min(delay, 30000))),
        retry,
      ])
      if (cancelRetry) return exchange(body)
      if (tokens !== null) throw new SignInError(text().unavailable)
      return null
    }
    if (renewing) throw new SignInError(text().unavailable)
    if (!response.ok) return null
    return (await response.json()) as {
      access_token: string
      refresh_token?: string
      expires_in?: number
    }
  }

  const refresh = async (held: Tokens, token: string): Promise<string | null> => {
    const stop = Promise.withResolvers<void>()
    cancelRetry = () => {
      cancelRetry = undefined
      stop.resolve()
    }
    const answer = await exchange(
      { grant_type: 'refresh_token', refresh_token: token },
      stop.promise,
    ).catch((error: unknown) => {
      throw error instanceof SignInError ? error : new SignInError(text().unavailable)
    })
    if (tokens !== held || (answer === null && !cancelRetry)) return null
    tokens = null
    if (answer === null) return null
    const access = keep(answer)
    return leaving?.weight === WEIGHT.out ? null : access
  }

  const leave = async (
    weight: number,
    go: (stands: () => boolean) => Promise<void>,
  ): Promise<void> => {
    if (leaving !== null && leaving.weight >= weight) return
    const mine = { weight }
    leaving = mine
    if (weight >= WEIGHT.switch) cancelRetry?.()
    try {
      await go(() => leaving === mine)
    } finally {
      if (leaving === mine) leaving = null
    }
  }

  const authorize =
    (returnTo: string, site: string | null) =>
    async (stands: () => boolean): Promise<void> => {
      const settings = await loadConfig()
      const pending: Pending = { verifier: randomValue(), state: randomValue(16), returnTo, site }
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: settings.clientId,
        redirect_uri: settings.redirectUri,
        scope: settings.scope,
        state: pending.state,
        code_challenge: await challengeOf(pending.verifier),
        code_challenge_method: 'S256',
        resource: settings.resource,
      })
      if (site !== null) query.set('site', site)
      if (!stands()) return
      deps.storage.setItem(PENDING, JSON.stringify(pending))
      deps.navigate(`/authorize?${query.toString()}`)
    }

  return {
    async signIn(returnTo: string): Promise<void> {
      await leave(WEIGHT.signIn, authorize(returnTo, deps.storage.getItem(SITE)))
    },

    async switchSite(site: string, returnTo: string): Promise<void> {
      await leave(WEIGHT.switch, authorize(returnTo, site))
    },

    async complete(callback: URL): Promise<string> {
      const stored = deps.storage.getItem(PENDING)
      deps.storage.removeItem(PENDING)
      const pending = stored === null ? null : (JSON.parse(stored) as Pending)
      const code = callback.searchParams.get('code')
      if (
        pending === null ||
        code === null ||
        callback.searchParams.get('state') !== pending.state
      ) {
        throw new SignInError(callback.searchParams.get('error_description') ?? text().lost)
      }
      const settings = await loadConfig()
      const answer = await exchange({
        grant_type: 'authorization_code',
        code,
        redirect_uri: settings.redirectUri,
        code_verifier: pending.verifier,
      })
      if (answer === null) throw new SignInError(text().refused)
      if (typeof pending.site === 'string') deps.storage.setItem(SITE, pending.site)
      keep(answer)
      return pending.returnTo
    },

    async token(): Promise<string | null> {
      if (tokens === null || leaving?.weight === WEIGHT.out) return null
      if (tokens.expiresAt - deps.now() > MARGIN_MS) return tokens.access
      if (tokens.refresh === null) {
        tokens = null
        return null
      }
      refreshing ??= refresh(tokens, tokens.refresh).finally(() => {
        cancelRetry = undefined
        refreshing = null
      })
      return refreshing
    },

    forget(): void {
      cancelRetry?.()
      tokens = null
    },

    async signOut(): Promise<void> {
      await leave(WEIGHT.out, async () => {
        const before = tokens?.refresh ?? null
        await refreshing?.catch(() => null)
        const held = tokens?.refresh ?? before
        tokens = null
        try {
          if (held !== null) {
            const settings = await loadConfig()
            await deps.fetch('/oauth/token', {
              method: 'POST',
              body: new URLSearchParams({
                token: held,
                token_type_hint: 'refresh_token',
                client_id: settings.clientId,
              }),
            })
          }
          await deps.fetch(SIGN_OUT, { method: 'POST', credentials: 'same-origin' })
        } finally {
          deps.navigate(`/signin?return_to=${encodeURIComponent('/admin/')}`)
        }
      })
    },
  }
}

export type Auth = ReturnType<typeof createAuth>
