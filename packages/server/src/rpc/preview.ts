import {
  canSignPreviews,
  HollwareError,
  makePreviewSession,
  verifyPreviewSession,
  type PreviewTarget,
} from '@hollware/core'
import * as z from 'zod'
import type { HollwarePreviewRpc, PreviewScope } from '../index.ts'
import type { CandidateView } from '../ports.ts'
import { redeemTicket } from '../preview/grants.ts'
import { contentStore } from '../site/content.ts'
import { createRpc, run, type RpcDeps, type RpcEnv } from './methods.ts'

const redeemInput = z.strictObject({ ticket: z.string(), origin: z.string() })

const ASK_AGAIN = 'Ask for a new preview link: preview_changeset or preview_entry makes one.'

function refused(message: string): HollwareError {
  return new HollwareError('invalid_preview', message, ASK_AGAIN)
}

function noSecret(): HollwareError {
  return new HollwareError(
    'invalid_preview',
    'This Hollware cannot open previews: it has no HOLLWARE_SECRET of 32 characters or more.',
    'Set the Worker secret HOLLWARE_SECRET (`hollware deploy` makes one), then ask for a new preview link.',
  )
}

function scopeOf(preview: unknown): PreviewScope {
  if (typeof preview === 'object' && preview !== null) {
    const { site, session, origin } = preview as Record<string, unknown>
    if (typeof site === 'string' && typeof session === 'string' && typeof origin === 'string') {
      return { site, session, origin }
    }
  }
  throw refused('The preview of the call is not a site, a session and an origin.')
}

async function stillCurrent(
  deps: RpcDeps,
  env: RpcEnv,
  site: string,
  target: PreviewTarget,
): Promise<void> {
  const store = contentStore(env, { clock: deps.clock })
  if ('entry' in target) {
    if ((await store.findEntryById(site, target.entry, 'head')) === null) {
      throw refused(`The entry ${target.entry} is no longer there.`)
    }
    return
  }
  const found = await store.findChangeset(site, target.changeset)
  if (found?.status !== 'open')
    throw refused(`The ChangeSet ${target.changeset} is no longer open.`)
  if (found.generation !== target.generation) {
    throw refused(`The ChangeSet ${target.changeset} has changed since this preview was opened.`)
  }
}

function candidateOf(
  deps: RpcDeps,
  env: RpcEnv,
  scope: PreviewScope,
): (site: string) => Promise<CandidateView> {
  return async (site) => {
    const checked = await verifyPreviewSession({
      secret: env.HOLLWARE_SECRET,
      site,
      session: scope.session,
      now: deps.clock.now(),
    })
    if (!checked.ok) {
      if (checked.reason === 'no_secret') throw noSecret()
      throw refused(
        checked.reason === 'expired' ? 'This preview has expired.' : 'This preview is not valid.',
      )
    }
    if (checked.origin !== scope.origin) throw refused('This preview was opened on another origin.')
    await stillCurrent(deps, env, site, checked.target)
    return 'entry' in checked.target
      ? { entry: checked.target.entry }
      : { changeset: checked.target.changeset }
  }
}

export function createPreviewRpc(deps: RpcDeps, env: RpcEnv): HollwarePreviewRpc {
  const reader = (preview: unknown) => {
    const scope = scopeOf(preview)
    return { site: scope.site, rpc: createRpc(deps, env, candidateOf(deps, env, scope)) }
  }
  return {
    redeem: (site, ticket, origin) =>
      run(
        deps,
        env,
        'redeem',
        site,
        redeemInput,
        () => ({ ticket, origin }),
        async (input) => {
          const secret = env.HOLLWARE_SECRET
          if (!canSignPreviews(secret)) throw noSecret()
          const now = deps.clock.now()
          const redeemed = await redeemTicket(env.DB, { site, ...input, now })
          if (redeemed === null) {
            throw refused(
              'This preview link is not valid here: it was opened already, it expired, or it is of another site or origin.',
            )
          }
          await stillCurrent(deps, env, site, redeemed)
          const made = await makePreviewSession({
            secret,
            site,
            target: redeemed,
            origin: input.origin,
            now,
          })
          return {
            session: made.session,
            expiresAt: made.expiresAt,
            changeset: 'changeset' in redeemed ? redeemed.changeset : null,
            entry: 'entry' in redeemed ? redeemed.entry : null,
          }
        },
      ),
    getEntry: async (preview, ...rest) => {
      const { site, rpc } = reader(preview)
      return rpc.getEntry(site, ...rest)
    },
    listEntries: async (preview, ...rest) => {
      const { site, rpc } = reader(preview)
      return rpc.listEntries(site, ...rest)
    },
    getTranslations: async (preview, ...rest) => {
      const { site, rpc } = reader(preview)
      return rpc.getTranslations(site, ...rest)
    },
    getNavigation: async (preview, ...rest) => {
      const { site, rpc } = reader(preview)
      return rpc.getNavigation(site, ...rest)
    },
    resolvePath: async (preview, ...rest) => {
      const { site, rpc } = reader(preview)
      return rpc.resolvePath(site, ...rest)
    },
    getMenu: async (preview, ...rest) => {
      const { site, rpc } = reader(preview)
      return rpc.getMenu(site, ...rest)
    },
    describeSite: async (preview) => {
      const { site, rpc } = reader(preview)
      return rpc.describeSite(site)
    },
    search: async (preview, ...rest) => {
      const { site, rpc } = reader(preview)
      return rpc.search(site, ...rest)
    },
    listRedirects: async (preview, ...rest) => {
      const { site, rpc } = reader(preview)
      return rpc.listRedirects(site, ...rest)
    },
  }
}
