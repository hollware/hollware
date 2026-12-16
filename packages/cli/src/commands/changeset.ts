import { abandonChangeset, createChangeset, getChangeset, listChangesets } from '@hollware/core'
import { parseFlags } from '../args.ts'
import { CliError, UsageError } from '../errors.ts'
import { printable } from '../format.ts'
import { openSession } from '../import/session.ts'
import type { Io } from '../io.ts'
import { readVersion } from '../version.ts'
import { mcpEndpoint, readToken } from './import.ts'

export const CHANGESET_USAGE = [
  'Usage: hollware changeset list --url <hollware url> (--token-file <file> | token on stdin) [--abandoned]',
  '       hollware changeset create <title> --url <hollware url> (--token-file <file> | token on stdin)',
  '       hollware changeset get <id> --url <hollware url> (--token-file <file> | token on stdin)',
  '       hollware changeset abandon <id> --url <hollware url> (--token-file <file> | token on stdin)',
  '',
  'The ChangeSets of a site: groups of changes that are seen, approved and go live together.',
  'list shows the open ones, newest first; create opens one with a title that says what it is',
  'for; get reads one; abandon drops an open one for good, and nothing of it reaches the site.',
  '',
  'Options:',
  '  --url <url>          The address of your Hollware, such as https://cms.example.com',
  '  --token-file <file>  A file with a personal token (content:read to read, content:write to change); without it, stdin',
  '  --abandoned          list: the abandoned ones instead of the open ones',
  '  --help               Show this help',
].join('\n')

interface Changeset {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly createdBy: string
  readonly createdAt: string
  readonly abandonedAt: string | null
  readonly activatedAt?: string | null
  readonly releaseId?: string | null
  readonly generation?: number
}

const line = (changeset: Changeset) =>
  `${changeset.id}  ${changeset.createdAt}  ${printable(changeset.title)}`

interface Approval {
  readonly status: string
  readonly reason: string | null
  readonly generation: number
  readonly base: { readonly activationSeq: number }
  readonly decision: number
  readonly decidedBy: string
  readonly decidedAt: string
}

const approvalLine = (approval: Approval) =>
  `  approval: ${approval.status}${approval.reason === null ? '' : ` (${approval.reason})`}, decision ${approval.decision} by ${approval.decidedBy} at ${approval.decidedAt}, of generation ${approval.generation} on activation ${approval.base.activationSeq}`

const described = (
  changeset: Changeset,
  hash: string | undefined,
  base: { readonly activationSeq: number } | undefined,
  approval: Approval | null | undefined,
  evidence:
    | { readonly snapshot: string; readonly current: number; readonly stale: number }
    | undefined,
) =>
  [
    `${changeset.id}: ${printable(changeset.title)}`,
    `  status: ${changeset.status}`,
    `  opened: ${changeset.createdAt} by ${changeset.createdBy}`,
    ...(changeset.abandonedAt === null ? [] : [`  abandoned: ${changeset.abandonedAt}`]),
    ...(changeset.activatedAt === null || changeset.activatedAt === undefined
      ? []
      : [
          `  activated: ${changeset.activatedAt} as ${changeset.releaseId ?? 'an unknown release'}`,
        ]),
    ...(changeset.generation === undefined || hash === undefined
      ? []
      : [`  generation: ${changeset.generation} (${hash})`]),
    ...(base === undefined ? [] : [`  base: activation ${base.activationSeq} of the site`]),
    ...(approval === null || approval === undefined ? [] : [approvalLine(approval)]),
    ...(evidence === undefined
      ? []
      : [
          `  evidence: ${evidence.current} current, ${evidence.stale} stale, snapshot ${evidence.snapshot}`,
        ]),
  ].join('\n')

export async function changeset(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...argv],
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      'token-file': { type: 'string' },
      abandoned: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help === true) {
    io.out(CHANGESET_USAGE)
    return 0
  }
  const [action, argument, ...extra] = positionals
  const takes = action === 'list' ? 0 : 1
  if (
    !['list', 'create', 'get', 'abandon'].includes(action ?? '') ||
    extra.length > 0 ||
    (takes === 0 ? argument !== undefined : argument === undefined)
  ) {
    throw new UsageError('changeset takes list, create <title>, get <id> or abandon <id>.')
  }
  if (values.abandoned === true && action !== 'list') {
    throw new UsageError('--abandoned goes with list only.')
  }
  if (values.url === undefined) {
    throw new UsageError(
      '--url is required: the address of your Hollware, such as https://cms.example.com.',
    )
  }
  const endpoint = mcpEndpoint(values.url)
  const token = await readToken(io, values['token-file'])
  const session = await openSession(endpoint, token, readVersion())
  try {
    if (!(await session.has(listChangesets.name))) {
      throw new CliError('this Hollware has no ChangeSets yet: update it to 1.16.0 or later.')
    }
    const target = argument ?? ''
    if (action === 'create') {
      const answer = await session.call(createChangeset, { title: target })
      io.out(`Opened ${answer.changeset.id}: ${printable(answer.changeset.title)}`)
      return 0
    }
    if (action === 'get') {
      const answer = await session.call(getChangeset, { id: target })
      if (answer.changeset === undefined) {
        throw new CliError(`there is no ChangeSet ${printable(target)} in this site.`)
      }
      io.out(
        described(answer.changeset, answer.hash, answer.base, answer.approval, answer.evidence),
      )
      return 0
    }
    if (action === 'abandon') {
      const answer = await session.call(abandonChangeset, { id: target })
      if (answer.outcome === 'abandoned') {
        io.out(`Abandoned ${target}: nothing of it reaches the site.`)
        return 0
      }
      throw new CliError(
        answer.outcome === 'not_open'
          ? `${printable(target)} is not open: it was abandoned at ${answer.changeset?.abandonedAt ?? 'an unknown time'}.`
          : `there is no ChangeSet ${printable(target)} in this site.`,
      )
    }
    const status = values.abandoned === true ? 'abandoned' : 'open'
    const found: Changeset[] = []
    let cursor: string | undefined
    do {
      const page = await session.call(listChangesets, {
        status,
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      })
      found.push(...page.changesets)
      cursor = page.nextCursor ?? undefined
    } while (cursor !== undefined)
    io.out(found.length === 0 ? `No ${status} ChangeSets.` : found.map(line).join('\n'))
    return 0
  } finally {
    await session.close()
  }
}
