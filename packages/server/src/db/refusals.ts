import { HollwareError } from '@hollware/core'
import {
  MAX_ACTIVE_GRANTS,
  MAX_AGENTS,
  MAX_CHANGESET_ITEMS,
  MAX_OPEN_CHANGESETS,
  MAX_TOKENS_PER_MEMBER,
} from '../limits.ts'

const LIMITS = {
  changeset_items: [
    `A ChangeSet holds at most ${MAX_CHANGESET_ITEMS} entries.`,
    'Activate or split the ChangeSet, then make the rest of the change in a new one.',
  ],
  changesets: [
    `A site keeps at most ${MAX_OPEN_CHANGESETS} ChangeSets open.`,
    'Activate or abandon an open ChangeSet, then create the new one.',
  ],
  grants: [
    `A site holds at most ${MAX_ACTIVE_GRANTS} active grants.`,
    'Revoke a grant the site no longer needs, or wait for one to expire.',
  ],
  agents: [
    `A site has at most ${MAX_AGENTS} agents.`,
    'Remove an agent the site no longer needs, then add the new one.',
  ],
  tokens: [
    `A member holds at most ${MAX_TOKENS_PER_MEMBER} personal tokens that have not expired or been revoked.`,
    'Revoke a token the member no longer uses, then create the new one.',
  ],
} as const

const RAISED = /hollware: limit_reached (\w+)/

function textOf(error: unknown): string {
  let text = ''
  for (let current = error, depth = 0; current instanceof Error && depth < 4; depth += 1) {
    text += ` ${current.message}`
    current = current.cause
  }
  return text
}

export function refusalOf(error: unknown): HollwareError | null {
  const limit = RAISED.exec(textOf(error))?.[1]
  if (limit === undefined || !Object.hasOwn(LIMITS, limit)) return null
  const [message, fix] = LIMITS[limit as keyof typeof LIMITS]
  return new HollwareError('limit_reached', message, fix)
}
