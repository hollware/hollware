import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vite-plus/test'
import { checkPinnedRelease, releaseOperations, releaseRoutes } from '../guards/pinned-release.ts'
import { describeViolations, type TextFile } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readText, REPO_ROOT } from '../support/repo.ts'

const PINNED = 'packages/cli/tests/support/server-2.4.1.ts'
const TAGS: readonly (readonly [string, string])[] = [
  ['@hollware/core@2.4.1', 'packages/core/src'],
  ['@hollware/server@2.4.1', 'packages/server/src'],
]

function git(args: readonly string[], input?: string): Buffer {
  const result = spawnSync('git', args, {
    cwd: REPO_ROOT,
    maxBuffer: 256 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  })
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${String(result.stderr)}. The tags ${TAGS.map(([tag]) => tag).join(' and ')} must be present: run git fetch origin --tags`,
    )
  }
  return result.stdout
}

function releaseFiles(): TextFile[] {
  const listed = TAGS.flatMap(([tag, directory]) =>
    git(['ls-tree', '-r', `${tag}:${directory}`])
      .toString('utf8')
      .split('\n')
      .map((line) => /^\d+ blob ([0-9a-f]+)\t(.+\.ts)$/.exec(line))
      .filter((match) => match !== null)
      .map(([, id = '', name = '']) => ({ id, path: `${directory}/${name}` })),
  )
  const out = git(['cat-file', '--batch'], `${listed.map((entry) => entry.id).join('\n')}\n`)
  const files: TextFile[] = []
  let at = 0
  for (const entry of listed) {
    const end = out.indexOf(0x0a, at)
    const size = Number(out.subarray(at, end).toString('utf8').split(' ')[2])
    files.push(file(entry.path, out.subarray(end + 1, end + 1 + size).toString('utf8')))
    at = end + 1 + size + 1
  }
  return files
}

describe('the copy of a Worker of 2.4.1 that the CLI tests pin', { timeout: 60_000 }, () => {
  it('equals the scopes, roles, token lookup, operations and token routes of the tags', () => {
    const release = releaseFiles()
    expect(releaseOperations(release).problems).toEqual([])
    expect(Object.keys(releaseOperations(release).operations)).toHaveLength(88)
    expect(releaseRoutes(release).problems).toEqual([])
    expect(releaseRoutes(release).routes).toHaveLength(58)
    expect(
      describeViolations(checkPinnedRelease({ release, pinned: file(PINNED, readText(PINNED)) })),
    ).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const SCOPES_TS = [
      "export const SCOPES = ['content:read', 'content:write'] as const",
      "export const IMPLIED = { 'content:write': ['content:read'] }",
      'export function isScope(value: string) { return SCOPES.includes(value) }',
      'export function withImplied(scopes: string[]) { return scopes }',
    ].join('\n')
    const ROLES_TS = [
      "export const ROLES = ['owner'] as const",
      'export function isRole(value: string) { return value === "owner" }',
      "export const ROLE_SCOPES = { owner: withImplied(['content:write']) }",
      'export function effectiveScopes(role: string) { return isRole(role) ? ROLE_SCOPES.owner : [] }',
    ].join('\n')
    const TOKEN_TS = [
      'const LOOKUP = `SELECT scopes FROM tokens WHERE hash = ?1`',
      'export function parseTokenScopes(json: string) { return JSON.parse(json) }',
    ].join('\n')
    const SPECS_TS = [
      "import { search } from './reads.ts'",
      "export const createDraft = defineOperation({ name: 'create_draft', scopes: ['content:write'] })",
      'export const OPERATIONS = [createDraft, search]',
    ].join('\n')
    const READS_TS =
      "export const search = defineOperation({ name: 'search', scopes: ['content:read'] })"
    const ROUTES_TS = [
      "const REDEEM = '/v1/preview/redeem'",
      "const INDEX = new Set(['/v1'])",
      "app.all('/mcp', serve)",
      'app.post(REDEEM, redeem)',
      'for (const path of INDEX) app.get(path, index)',
      "app.get('/health', health)",
      'app.all(`/.well-known/${path}`, metadata)',
      "app.use('/v1/*', guard)",
    ].join('\n')
    const release = [
      file('packages/core/src/scopes.ts', SCOPES_TS),
      file('packages/core/src/operations/specs.ts', SPECS_TS),
      file('packages/core/src/operations/reads.ts', READS_TS),
      file('packages/server/src/auth/roles.ts', ROLES_TS),
      file('packages/server/src/auth/token.ts', TOKEN_TS),
      file('packages/server/src/http/routes.ts', ROUTES_TS),
    ]
    const PINNED_TS = [
      "const SCOPES = ['content:read', 'content:write'] as const",
      "const IMPLIED = { 'content:write': ['content:read'] }",
      'function isScope(value: string) {\n  return SCOPES.includes(value)\n}',
      'function withImplied(scopes: string[]) { return scopes }',
      "const ROLES = ['owner'] as const",
      'function isRole(value: string) { return value === "owner" }',
      "const ROLE_SCOPES = { owner: withImplied(['content:write']) }",
      'function effectiveScopes(role: string) { return isRole(role) ? ROLE_SCOPES.owner : [] }',
      'const LOOKUP = `SELECT scopes FROM tokens WHERE hash = ?1`',
      'function parseTokenScopes(json: string) { return JSON.parse(json) }',
      "export const OPERATIONS_2_4_1 = { create_draft: ['content:write'], search: ['content:read'] }",
      "export const TOKEN_ROUTES_2_4_1 = [['ALL', '/mcp', 'protocol'], ['POST', '/v1/preview/redeem', ['content:read']]]",
      "export const PUBLIC_ROUTES_2_4_1 = [['GET', '/v1']]",
    ].join('\n')
    const check = (pinned: string) =>
      checkPinnedRelease({ release, pinned: file(PINNED, pinned) }).map(
        (violation) => `${violation.rule}: ${violation.message}`,
      )

    it('accepts a copy equal to the release, whatever its whitespace', () => {
      expect(check(PINNED_TS)).toEqual([])
    })

    it('reads the routes of literal paths, constants and loops over constant sets', () => {
      expect(releaseRoutes(release)).toEqual({
        routes: ['ALL /mcp', 'GET /v1', 'POST /v1/preview/redeem'],
        problems: [],
      })
    })

    it('reports a route whose path it cannot read', () => {
      expect(
        releaseRoutes([file('packages/server/src/a.ts', 'app.get(pathOf(site), read)')]).problems,
      ).toEqual([
        'packages/server/src/a.ts: the path of app.get at offset 8 is not a string this guard can read',
      ])
    })

    it.each([
      [
        "search: ['content:read'] }",
        "search: ['review:read'] }",
        'pinned-release/drift: operation search needs ["content:read"] in the release, not ["review:read"]',
      ],
      [
        ", search: ['content:read'] }",
        ' }',
        'pinned-release/drift: operation search of the release is missing',
      ],
      [
        "['ALL', '/mcp', 'protocol'], ",
        '',
        'pinned-release/drift: route ALL /mcp of the release is missing',
      ],
      [
        "[['GET', '/v1']]",
        "[['GET', '/v1'], ['GET', '/v1/admin/me']]",
        'pinned-release/drift: route GET /v1/admin/me is not one of the release',
      ],
      [
        "[['GET', '/v1']]",
        "[['GET', '/v1'], ['ALL', '/mcp']]",
        'pinned-release/copy: route ALL /mcp is listed more than once',
      ],
      [
        "owner: withImplied(['content:write'])",
        "owner: withImplied(['content:read'])",
        'pinned-release/drift: ROLE_SCOPES differs from packages/server/src/auth/roles.ts of the release',
      ],
      [
        'WHERE hash = ?1`\nfunction parseTokenScopes',
        'WHERE hash = ?1 AND bounds IS NULL`\nfunction parseTokenScopes',
        'pinned-release/drift: LOOKUP differs from packages/server/src/auth/token.ts of the release',
      ],
      [
        'return isRole(role) ? ROLE_SCOPES.owner : []',
        'return ROLE_SCOPES.owner',
        'pinned-release/drift: function effectiveScopes differs from packages/server/src/auth/roles.ts of the release',
      ],
      [
        "const IMPLIED = { 'content:write': ['content:read'] }",
        'const IMPLIED = {}',
        'pinned-release/drift: IMPLIED differs from packages/core/src/scopes.ts of the release',
      ],
      [
        'function parseTokenScopes(json: string) { return JSON.parse(json) }',
        '',
        'pinned-release/copy: the copy declares no function parseTokenScopes',
      ],
    ])('reports a copy that changed %j into %j', (from, to, violation) => {
      expect(PINNED_TS.includes(from)).toBe(true)
      expect(check(PINNED_TS.replace(from, to))).toEqual([violation])
    })

    it('reports an operation of the release whose definition it cannot read', () => {
      const broken = release.map((entry) =>
        entry.path === 'packages/core/src/operations/specs.ts'
          ? file(entry.path, SPECS_TS.replace('[createDraft, search]', '[createDraft, ...more]'))
          : entry,
      )
      expect(releaseOperations(broken).problems).toEqual([
        'an element of OPERATIONS at offset 172 is no operation defined by defineOperation with a literal name',
      ])
    })
  })
})
