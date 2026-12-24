import {
  AGENT_SCOPE_CEILING,
  BOUNDED_SCOPES,
  boundedGrant,
  effectiveScopes,
  hashPersonalToken,
  isRole,
  isScope,
  parseTokenBounds,
  PERSONAL_TOKEN_TTL_DAYS,
  ROLE_SCOPES,
  type Scope,
} from '@hollware/core'
import { parseFlags } from '../args.ts'
import { chooseTarget, migrateCommand, query, resolveDatabase, type Row } from '../d1.ts'
import { inDays, newId, newPersonalToken, newReadToken } from '../entropy.ts'
import { CliError, UsageError } from '../errors.ts'
import { printable, table } from '../format.ts'
import type { Io } from '../io.ts'
import { publicUrlOf } from '../public-url.ts'
import {
  agentMemberQuery,
  insertToken,
  listTokens,
  parseBounds,
  parseExpiresAt,
  parseExpiresInDays,
  parseLabel,
  parseScopes,
  parseSiteKey,
  parseTokenId,
  parseUserId,
  revokeToken,
  sitesAndOwnerQuery,
  tokenSitesQuery,
} from '../sql.ts'
import { deliverToken, tokenFileOf } from '../token-output.ts'

const WHERE_FLAGS = [
  '  --site <key>       The site (default: the only site of the database)',
  '  --local            Use the local database (the default)',
  '  --remote           Use the database in Cloudflare',
  '  --database <name>  The D1 database, by name or binding (default: the binding "DB" of cloudflare.config.ts)',
  '  --help             Show this help',
]

export const TOKEN_USAGE = [
  'Usage: hollware token <command> [options]',
  '',
  'Commands:',
  '  create  Create a personal token and print it once',
  '  list    List the tokens of a site, never their hashes',
  '  revoke  Revoke a token',
  '',
  'Run "hollware token <command> --help" for the options of a command.',
].join('\n')

export const TOKEN_CREATE_USAGE = [
  'Usage: hollware token create --label <text> [--scopes <list> | --read] [--member <usr_…>]',
  '                             [--collections <list>] [--paths <list>] [--changeset <chs_…>]',
  '                             [--expires-in-days <n> | --expires-at <date> | --no-expiry]',
  '                             [--token-file <path> [--force]] [--json]',
  '                             [--site <key>] [--local | --remote] [--database <name>]',
  '',
  "Creates a personal token for the site's owner and prints it once; Hollware keeps only its hash.",
  'With --read, a read token (hw_read_): it reads the published content of the site over the read',
  'API (GET /v1/...) and nothing else, so a site may use it at build time or in the browser.',
  "With --member, the token is an agent member's: what it writes is the agent's, and it holds an",
  "author's scopes at most, so it asks for review instead of publishing.",
  'With --collections, --paths or --changeset, a bounded token: it reads and writes the entries',
  'within its bounds over MCP or /v1/ops, through a few operations, and asks for review to publish.',
  '',
  'Options:',
  '  --label <text>          What the token is for, 1 to 64 characters (required)',
  '  --read                  A read token: content:read, published content, the read API only',
  '  --member <usr_…>        A token of this agent member of the site ("hollware agent list" shows them)',
  '  --collections <list>    Bounded to these collections, comma-separated, such as guides,blog',
  '  --paths <list>          Bounded to the entries at these paths of slugs and under them, such as',
  '                          handbook,docs/setup',
  '  --changeset <chs_…>     Bounded to writing in this ChangeSet; without it, it writes drafts and in',
  '                          the ChangeSets it opens',
  '  --scopes <list>         Comma-separated: content:read, content:write, content:publish, schema:admin,',
  '                          site:owner, review:read, review:comment; or one primitive: entries:write,',
  '                          changesets:write, menus:manage, layouts:manage, media:write,',
  '                          versions:manage, analytics:manage, webhooks:manage',
  '                          (default: content:read,content:write)',
  `  --expires-in-days <n>   Days until it expires, 1 to 365 (default: ${PERSONAL_TOKEN_TTL_DAYS}; a read token never expires)`,
  '  --expires-at <date>     When it expires: a date or time of the future, such as 2027-06-30',
  '  --no-expiry             A token that never expires, until "hollware token revoke"',
  '  --token-file <path>     Write the token to this file (mode 0600) and print its path instead of the',
  '                          token; it refuses a file that exists, unless --force',
  '  --force                 Replace the file of --token-file',
  '  --json                  One JSON object on stdout and nothing else: site, tokenId, kind, member',
  '                          (null: the owner), label, scopes, bounds (null: none), token or tokenFile,',
  '                          expiresAt (null: never), mcpUrl, readApiUrl (a URL that is not known is null)',
  ...WHERE_FLAGS,
].join('\n')

export const TOKEN_LIST_USAGE = [
  'Usage: hollware token list [--site <key>] [--local | --remote] [--database <name>]',
  '',
  'Lists the tokens of a site: id, label, whose, status, expiry, last use and the scopes it stores that Hollware grants. Never the hashes.',
  'Hollware refuses a bounded token whose stored bounds are incomplete, "refused (bounds)", or whose',
  'member\'s role allows none of its scopes or is no role, "refused (role)", and any token whose user is no member, "refused (member)".',
  'A revoked token shows "revoked" and an expired one "expired" before any refusal, as Hollware checks them.',
  '',
  'Options:',
  ...WHERE_FLAGS,
].join('\n')

export const TOKEN_REVOKE_USAGE = [
  'Usage: hollware token revoke <id> [--site <key>] [--local | --remote] [--database <name>]',
  '',
  'Revokes a token: the server refuses it from now on. "hollware token list" shows the ids.',
  '',
  'Options:',
  ...WHERE_FLAGS,
].join('\n')

export const DEFAULT_SCOPES: readonly Scope[] = ['content:read', 'content:write']

export async function token(argv: readonly string[], io: Io): Promise<number> {
  const [subcommand, ...rest] = argv
  switch (subcommand) {
    case undefined:
    case '--help':
      io.out(TOKEN_USAGE)
      return 0
    case 'create':
      return createToken(rest, io)
    case 'list':
      return listTokenRows(rest, io)
    case 'revoke':
      return revokeTokenById(rest, io)
    default:
      throw new UsageError(
        `unknown command "${printable(subcommand)}": use create, list or revoke.`,
      )
  }
}

export const WHERE_OPTIONS = {
  site: { type: 'string' },
  local: { type: 'boolean' },
  remote: { type: 'boolean' },
  database: { type: 'string' },
  help: { type: 'boolean' },
} as const

async function createToken(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseFlags({
    args: [...argv],
    allowPositionals: false,
    options: {
      ...WHERE_OPTIONS,
      label: { type: 'string' },
      scopes: { type: 'string' },
      read: { type: 'boolean' },
      member: { type: 'string' },
      collections: { type: 'string' },
      paths: { type: 'string' },
      changeset: { type: 'string' },
      'expires-in-days': { type: 'string' },
      'expires-at': { type: 'string' },
      'no-expiry': { type: 'boolean' },
      'token-file': { type: 'string' },
      force: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  })
  if (values.help === true) {
    io.out(TOKEN_CREATE_USAGE)
    return 0
  }
  const read = values.read === true
  if (read && values.scopes !== undefined) {
    throw new UsageError('--read and --scopes cannot be used together: a read token only reads.')
  }
  if (values.label === undefined) {
    throw new UsageError(
      '--label is required: say what the token is for, such as "ci" or "claude-code".',
    )
  }
  const label = parseLabel(values.label)
  const siteFlag = values.site === undefined ? undefined : parseSiteKey(values.site)
  const scopes: readonly Scope[] = read
    ? ['content:read']
    : values.scopes === undefined
      ? DEFAULT_SCOPES
      : parseScopes(values.scopes)
  const member = values.member === undefined ? undefined : parseUserId(values.member)
  const bounds = parseBounds(values)
  if (bounds !== null) {
    if (read) {
      throw new UsageError(
        '--read cannot be bounded: a read token reads what the site publishes, all of it.',
      )
    }
    const beyond = scopes.filter((scope) => !BOUNDED_SCOPES.includes(scope))
    if (beyond.length > 0) {
      throw new UsageError(
        `a bounded token never holds ${beyond.join(', ')}: choose among ${BOUNDED_SCOPES.join(', ')}. It writes drafts within its bounds and asks for review.`,
      )
    }
  }
  if (member !== undefined) {
    if (read) {
      throw new UsageError(
        '--member and --read cannot be used together: an agent gets a personal token.',
      )
    }
    const beyond = scopes.filter((scope) => !AGENT_SCOPE_CEILING.includes(scope))
    if (beyond.length > 0) {
      throw new UsageError(
        `an agent's token never holds ${beyond.join(', ')}: choose among ${AGENT_SCOPE_CEILING.join(', ')}. An agent writes drafts and asks for review, and a person publishes.`,
      )
    }
  }
  const expiries = [values['expires-in-days'], values['expires-at'], values['no-expiry']]
  if (expiries.filter((value) => value !== undefined).length > 1) {
    throw new UsageError('use one of --expires-in-days, --expires-at and --no-expiry.')
  }
  const now = io.now()
  const expiresAt =
    values['expires-at'] !== undefined
      ? parseExpiresAt(values['expires-at'], now)
      : values['expires-in-days'] !== undefined
        ? inDays(now, parseExpiresInDays(values['expires-in-days']))
        : values['no-expiry'] === true || read
          ? null
          : inDays(now, PERSONAL_TOKEN_TTL_DAYS)
  const tokenFile = tokenFileOf(io, values['token-file'], values.force)
  const target = chooseTarget(values)
  const database = await resolveDatabase(io, values.database)

  const [siteRows = [], ownerRows = []] = await query(
    io.wrangler,
    database,
    target,
    sitesAndOwnerQuery(),
  )
  const site = chooseSite(siteRows, siteFlag)
  const ownerId = firstId(ownerRows)
  if (ownerId === undefined) {
    throw new CliError('the database has no owner yet. Run "hollware init --site <key>" first.')
  }
  if (member !== undefined) {
    const [[agent] = []] = await query(
      io.wrangler,
      database,
      target,
      agentMemberQuery(site, member),
    )
    if (agent === undefined) {
      throw new CliError(
        `${member} is no agent member of the site "${site}". "hollware agent list" shows the ones that are.`,
      )
    }
    const role = String(agent.role)
    if (
      bounds !== null &&
      typeof boundedGrant(JSON.stringify({ ...bounds, scopes }), 'personal', role) === 'string'
    ) {
      const allowed = isRole(role)
        ? ROLE_SCOPES[role].filter((scope) => BOUNDED_SCOPES.includes(scope))
        : []
      throw new CliError(
        `the role of the agent ${member} in the site "${site}", ${printable(role)}, allows none of ${scopes.join(', ')}: Hollware would refuse the token. ${allowed.length === 0 ? 'Make it for an agent member that is an author.' : `Ask for --scopes ${allowed.join(',')}, which that role allows, or make it for an agent member that is an author.`}`,
      )
    }
  }

  const id = newId(io, 'token')
  const secret = read ? newReadToken(io) : newPersonalToken(io)
  await query(
    io.wrangler,
    database,
    target,
    insertToken({
      ...(read ? { kind: 'read' as const } : {}),
      ...(bounds === null ? {} : { bounds }),
      id,
      site,
      userId: member ?? ownerId,
      label,
      hash: await hashPersonalToken(secret),
      scopes,
      expiresAt,
      now: now.toISOString(),
    }),
  )
  const delivered = deliverToken(tokenFile, secret)
  const url = await publicUrlOf(io, undefined)
  const changesetCheck =
    bounds === null || bounds.changeset === null
      ? null
      : `Hollware checks the ChangeSet ${bounds.changeset} when the token is first used: unless the site "${site}" holds it open, every call is refused. Check it with "hollware changeset get ${bounds.changeset} --url ${url ?? '<hollware url>'} --token-file ${'tokenFile' in delivered ? delivered.tokenFile : '<file>'}", or get_changeset over MCP.`
  if (changesetCheck !== null) io.err(changesetCheck)
  if (values.json === true) {
    io.out(
      JSON.stringify({
        site,
        tokenId: id,
        kind: read ? 'read' : 'personal',
        member: member ?? null,
        label,
        scopes,
        bounds,
        changesetCheck,
        ...delivered,
        expiresAt,
        mcpUrl: url === undefined ? null : `${url}/mcp`,
        readApiUrl: url === undefined ? null : `${url}/v1`,
      }),
    )
    return 0
  }
  io.out(
    [
      `Created ${read ? 'read token' : 'token'} ${id} for ${member === undefined ? '' : `the agent ${member} of `}the site "${site}".`,
      '',
      `Label    ${label}`,
      `Scopes   ${scopes.join(' ')}`,
      ...(bounds === null ? [] : [`Bounds   ${boundsOf(bounds)}`]),
      expiresAt === null
        ? 'Expires  never (revoke it with hollware token revoke)'
        : `Expires  ${expiresAt}${inWords(now, expiresAt)}`,
      '',
      ...('tokenFile' in delivered
        ? [
            `The token is in ${delivered.tokenFile}, readable by you only. It is shown only once: Hollware keeps just its hash.`,
          ]
        : ['The token. It is shown only once: Hollware keeps just its hash.', '', secret]),
    ].join('\n'),
  )
  return 0
}

async function listTokenRows(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseFlags({
    args: [...argv],
    allowPositionals: false,
    options: WHERE_OPTIONS,
  })
  if (values.help === true) {
    io.out(TOKEN_LIST_USAGE)
    return 0
  }
  const siteFlag = values.site === undefined ? undefined : parseSiteKey(values.site)
  const target = chooseTarget(values)
  const database = await resolveDatabase(io, values.database)

  const [siteRows = [], columns = []] = await query(
    io.wrangler,
    database,
    target,
    tokenSitesQuery(),
  )
  const site = chooseSite(siteRows, siteFlag)
  const bounded = columns[0]?.bounded === 1
  const [rows = []] = await query(io.wrangler, database, target, listTokens(site, bounded))
  if (rows.length === 0) {
    io.out(`The site "${site}" has no tokens.`)
    return 0
  }
  const now = io.now()
  const anyBounds = rows.some((row) => typeof row.bounds === 'string')
  io.out(
    table(
      [
        'ID',
        'LABEL',
        'WHOSE',
        'STATUS',
        'EXPIRES',
        'LAST USED',
        'SCOPES',
        ...(anyBounds ? ['BOUNDS'] : []),
      ],
      rows.map((row) => [
        text(row.id),
        text(row.label),
        row.user_kind === 'agent' ? `agent ${text(row.user_name)}` : text(row.user_name, 'owner'),
        statusOf(row, now),
        text(row.expires_at, 'never'),
        text(row.last_used_at, 'never'),
        scopesShown(row),
        ...(anyBounds ? [storedBounds(row.bounds)] : []),
      ]),
    ),
  )
  if (!bounded) {
    io.err(
      `This database has no bounds of tokens yet. Run "${migrateCommand(target, database)}" to apply the migrations of this release.`,
    )
  }
  return 0
}

async function revokeTokenById(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...argv],
    allowPositionals: true,
    options: WHERE_OPTIONS,
  })
  if (values.help === true) {
    io.out(TOKEN_REVOKE_USAGE)
    return 0
  }
  const [rawId, ...extra] = positionals
  if (rawId === undefined || extra.length > 0) {
    throw new UsageError('revoke takes the id of one token: hollware token revoke <id>.')
  }
  const id = parseTokenId(rawId)
  const site = values.site === undefined ? undefined : parseSiteKey(values.site)
  const target = chooseTarget(values)
  const database = await resolveDatabase(io, values.database)

  const [revoked = [], current = []] = await query(
    io.wrangler,
    database,
    target,
    revokeToken(id, site, io.now().toISOString()),
  )
  if (revoked.length > 0) {
    io.out(`Revoked token ${id}.`)
    return 0
  }
  const [row] = current
  if (row === undefined) {
    const inSite = site === undefined ? '' : ` in the site "${site}"`
    throw new CliError(`there is no token ${id}${inSite}. "hollware token list" shows the tokens.`)
  }
  io.out(`Token ${id} was already revoked at ${text(row.revoked_at)}. Nothing changed.`)
  return 0
}

export function chooseSite(rows: readonly Row[], site: string | undefined): string {
  const sites = rows.map((row) => row.id).filter((id): id is string => typeof id === 'string')
  if (site !== undefined) {
    if (!sites.includes(site)) {
      throw new CliError(
        `the database has no site "${site}"${sites.length === 0 ? '' : ` (it has ${sites.join(', ')})`}. Run "hollware init --site ${site}" to create it.`,
      )
    }
    return site
  }
  const [only, ...others] = sites
  if (only === undefined) {
    throw new CliError('the database has no site yet. Run "hollware init --site <key>" first.')
  }
  if (others.length > 0) {
    throw new CliError(
      `the database has several sites (${sites.join(', ')}): choose one with --site <key>.`,
    )
  }
  return only
}

function firstId(rows: readonly Row[]): string | undefined {
  const [row] = rows
  return typeof row?.id === 'string' ? row.id : undefined
}

function text(value: unknown, otherwise = ''): string {
  return typeof value === 'string' ? printable(value) : otherwise
}

function statusOf(row: Row, now: Date): string {
  if (typeof row.revoked_at === 'string') return 'revoked'
  if (typeof row.expires_at === 'string') {
    const instant = Date.parse(row.expires_at)
    if (Number.isNaN(instant) || instant <= now.getTime()) return 'expired'
  }
  const granted = boundedOf(row)
  return typeof granted === 'string' ? `refused (${granted})` : 'active'
}

function storedScopes(row: Row): Scope[] {
  try {
    const parsed: unknown = typeof row.scopes === 'string' ? JSON.parse(row.scopes) : null
    return Array.isArray(parsed) ? parsed.filter(isScope) : []
  } catch {
    return []
  }
}

function boundedOf(row: Row): ReturnType<typeof boundedGrant> {
  return boundedGrant(
    typeof row.bounds === 'string' ? row.bounds : null,
    String(row.kind),
    typeof row.role === 'string' ? row.role : null,
  )
}

function scopesShown(row: Row): string {
  const granted = boundedOf(row)
  if (typeof granted === 'string') return ''
  const stored: readonly unknown[] =
    granted === null
      ? storedScopes(row)
      : (parseTokenBounds(String(row.bounds), String(row.kind))?.scopes ?? [])
  return (granted?.scopes ?? effectiveScopes(String(row.role), storedScopes(row)))
    .filter((scope) => stored.includes(scope) && (row.kind !== 'read' || scope === 'content:read'))
    .join(' ')
}

function boundsOf(bounds: {
  readonly collections: readonly string[] | null
  readonly paths: readonly string[] | null
  readonly changeset: string | null
}): string {
  return [
    bounds.collections === null ? null : `collections ${bounds.collections.join(',')}`,
    bounds.paths === null ? null : `paths ${bounds.paths.join(',')}`,
    bounds.changeset === null ? null : `ChangeSet ${bounds.changeset}`,
  ]
    .filter((part) => part !== null)
    .join('; ')
}

function storedBounds(value: unknown): string {
  if (typeof value !== 'string') return 'none'
  try {
    const parsed: unknown = JSON.parse(value)
    const list = (key: string) => {
      const items: unknown = Reflect.get(Object(parsed), key)
      return Array.isArray(items) ? items.filter((one) => typeof one === 'string') : null
    }
    const changeset: unknown = Reflect.get(Object(parsed), 'changeset')
    return printable(
      boundsOf({
        collections: list('collections'),
        paths: list('paths'),
        changeset: typeof changeset === 'string' ? changeset : null,
      }),
    )
  } catch {
    return printable(value)
  }
}

function inWords(now: Date, expiresAt: string): string {
  const days = Math.round((Date.parse(expiresAt) - now.getTime()) / 86_400_000)
  return days < 1 ? '' : ` (in ${days} ${days === 1 ? 'day' : 'days'})`
}
