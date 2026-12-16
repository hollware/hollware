import { HollwareError } from '@hollware/core'
import {
  MAX_ACTIVE_GRANTS,
  MAX_AGENTS,
  MAX_CHANGESET_ITEMS,
  MAX_OPEN_CHANGESETS,
  MAX_TOKENS_PER_MEMBER,
} from '../limits.ts'
import type { GrantRecord } from '../ports.ts'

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

export type GrantUsage = {
  readonly used_operations: number
  readonly used_revisions: number
  readonly used_bytes: number
  readonly max_operations: number | null
  readonly max_revisions: number | null
  readonly max_bytes: number | null
}

const UNITS = {
  operations: ['used_operations', 'max_operations', 'changes'],
  revisions: ['used_revisions', 'max_revisions', 'revisions'],
  bytes: ['used_bytes', 'max_bytes', 'bytes of Markdown'],
} as const

function overBudget(
  unit: string,
  grant: GrantRecord | undefined,
  usage: ((id: string) => GrantUsage | undefined) | undefined,
): HollwareError {
  const fix = 'Ask the person who issued the grant for a new one with a larger budget.'
  const row = grant === undefined ? undefined : usage?.(grant.id)
  if (grant === undefined || row === undefined || !Object.hasOwn(UNITS, unit)) {
    return new HollwareError('over_budget', 'This change is over the budget of its grant.', fix)
  }
  const [used, max, noun] = UNITS[unit as keyof typeof UNITS]
  const limit = row[max] ?? 0
  return new HollwareError(
    'over_budget',
    `The grant ${grant.id} used ${row[used]} of its ${limit} ${noun}: ${Math.max(0, limit - row[used])} left, and this change needs more.`,
    fix,
  )
}

const GRANT_REFUSALS: Readonly<Record<string, HollwareError>> = {
  outside_grant: new HollwareError(
    'insufficient_scope',
    'The grant this change runs under changes only the ChangeSets its agent opened, and takes the place of no review a person asked for.',
    'Make the change in a ChangeSet the agent opened with create_changeset. When a person asked for the review of one that changed since, ask them to ask for it again.',
  ),
  grant_revoked: new HollwareError(
    'unauthorized',
    'The grant this change runs under was revoked.',
    'Ask a person of the site for a new grant.',
  ),
  grant_expired: new HollwareError(
    'unauthorized',
    'The grant this change runs under expired.',
    'Ask a person of the site for a new grant.',
  ),
}

const GRANT_RAISED = /hollware: (outside_grant|grant_revoked|grant_expired|over_budget (\w+))/

export function refusalOf(
  error: unknown,
  grant?: GrantRecord,
  usage?: (id: string) => GrantUsage | undefined,
): HollwareError | null {
  const text = textOf(error)
  const raised = GRANT_RAISED.exec(text)
  if (raised !== null) {
    const [, name = '', unit] = raised
    return unit === undefined ? (GRANT_REFUSALS[name] ?? null) : overBudget(unit, grant, usage)
  }
  const limit = RAISED.exec(text)?.[1]
  if (limit === undefined || !Object.hasOwn(LIMITS, limit)) return null
  const [message, fix] = LIMITS[limit as keyof typeof LIMITS]
  return new HollwareError('limit_reached', message, fix)
}
