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
    const { gates } = releaseRoutes(release)
    expect(
      Object.fromEntries(
        [
          'ALL /mcp',
          'ALL /mcp/editorial',
          'POST /v1/ops/:name',
          'GET /v1/site',
          'POST /v1/preview/redeem',
          'PUT /v1/assets',
          'DELETE /v1/uploads/:id',
          'GET /v1/backups/:date',
          'GET /v1/assets/:id/original',
          'GET /v1/admin/me',
          'GET /v1/openapi.json',
          'GET /v1',
        ].map((route) => [route, gates.get(route) ?? 'underived']),
      ),
    ).toEqual({
      'ALL /mcp': 'underived',
      'ALL /mcp/editorial': 'underived',
      'POST /v1/ops/:name': 'operation',
      'GET /v1/site': ['content:read'],
      'POST /v1/preview/redeem': ['content:read'],
      'PUT /v1/assets': ['media:write'],
      'DELETE /v1/uploads/:id': ['media:write'],
      'GET /v1/backups/:date': ['site:owner'],
      'GET /v1/assets/:id/original': ['content:read'],
      'GET /v1/admin/me': 'admin',
      'GET /v1/openapi.json': 'public',
      'GET /v1': 'public',
    })
    expect(gates.size).toBe(56)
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
    const READS_TS = [
      "export const search = defineOperation({ name: 'search', scopes: ['content:read'] })",
      "export const uploadAsset = defineOperation({ name: 'upload_asset', scopes: ['media:write'] })",
    ].join('\n')
    const WHOLE_SITE_TS = [
      'export function refusedWholeSite(principal: Principal, metadataUrl: string) {',
      "  if (!principal.scopes.includes('content:read')) {",
      "    return insufficientScope(['content:read'], metadataUrl)",
      '  }',
      '  return null',
      '}',
    ].join('\n')
    const ROUTES_TS = [
      "const REDEEM = '/v1/preview/redeem'",
      "const INDEX = new Set(['/v1'])",
      "app.all('/mcp', serve)",
      "app.use('/v1/*', async (c, next) => {",
      "  if (c.req.path.startsWith('/v1/ops/')) return next()",
      '  if (INDEX.has(c.req.path)) return next()',
      '  return options.protect(c, (principal) => refusedWholeSite(principal, url) ?? next())',
      '})',
      'app.post(REDEEM, redeem)',
      'for (const path of INDEX) app.get(path, index)',
      "app.get('/health', health)",
      'app.all(`/.well-known/${path}`, metadata)',
    ].join('\n')
    const OPS_TS = [
      "app.post('/v1/ops/:name', (c) =>",
      "  options.protect(c, (principal) => cross(OPERATIONS.find((spec) => spec.name === c.req.param('name')), principal)),",
      ')',
    ].join('\n')
    const ADMIN_TS = [
      'const admin = (handle) => (c) =>',
      "  options.protect(c, (principal) => (principal.kind !== 'oauth' ? refused() : handle(c, principal)))",
      "app.get('/v1/admin/me', admin(me))",
    ].join('\n')
    const WRITES_TS = [
      "import { uploadAsset as uploadAssetSpec } from '@hollware/core'",
      'const asWriter = (c, proceed) =>',
      '  protectWrites(c, (principal) =>',
      '    missingScopes(principal, uploadAssetSpec.scopes).length > 0 ? refused() : proceed(principal),',
      '  )',
      "app.put('/v1/assets', (c) => asWriter(c, put))",
      "app.get('/v1/backups/:date', (c) =>",
      "  protectWrites(c, (principal) => (missingScopes(principal, ['site:owner']).length > 0 ? refused() : backup())),",
      ')',
    ].join('\n')
    const release = [
      file('packages/core/src/scopes.ts', SCOPES_TS),
      file('packages/core/src/operations/specs.ts', SPECS_TS),
      file('packages/core/src/operations/reads.ts', READS_TS),
      file('packages/server/src/auth/roles.ts', ROLES_TS),
      file('packages/server/src/auth/token.ts', TOKEN_TS),
      file('packages/server/src/http/whole-site.ts', WHOLE_SITE_TS),
      file('packages/server/src/http/routes.ts', ROUTES_TS),
      file('packages/server/src/http/ops-api.ts', OPS_TS),
      file('packages/server/src/http/admin-api.ts', ADMIN_TS),
      file('packages/server/src/http/writes.ts', WRITES_TS),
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
      'export const TOKEN_ROUTES_2_4_1 = [',
      "  ['ALL', '/mcp', 'protocol'],",
      "  ['POST', '/v1/preview/redeem', ['content:read']],",
      "  ['POST', '/v1/ops/:name', 'operation'],",
      "  ['GET', '/v1/admin/me', 'admin'],",
      "  ['PUT', '/v1/assets', ['media:write']],",
      "  ['GET', '/v1/backups/:date', ['site:owner']],",
      ']',
      "export const PROBED_2_4_1 = [['ALL', '/mcp', 'protocol', { initialize: 200, 'tools/call': 403 }]]",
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
        routes: [
          'ALL /mcp',
          'GET /v1',
          'GET /v1/admin/me',
          'GET /v1/backups/:date',
          'POST /v1/ops/:name',
          'POST /v1/preview/redeem',
          'PUT /v1/assets',
        ],
        gates: new Map<string, unknown>([
          ['POST /v1/preview/redeem', ['content:read']],
          ['GET /v1', 'public'],
          ['POST /v1/ops/:name', 'operation'],
          ['GET /v1/admin/me', 'admin'],
          ['PUT /v1/assets', ['media:write']],
          ['GET /v1/backups/:date', ['site:owner']],
        ]),
        problems: [],
      })
    })

    const withRelease = (path: string, from: string, to: string) => {
      const source = release.find((entry) => entry.path === path)?.text ?? ''
      expect(source.includes(from)).toBe(true)
      return release.map((entry) =>
        entry.path === path ? file(path, source.replace(from, to)) : entry,
      )
    }

    it.each([
      [
        'packages/server/src/http/writes.ts',
        'uploadAssetSpec.scopes',
        'otherSpec.scopes',
        'packages/server/src/http/writes.ts: route PUT /v1/assets: otherSpec.scopes names no operation of @hollware/core defined by defineOperation with literal scopes',
      ],
      [
        'packages/server/src/http/writes.ts',
        "missingScopes(principal, ['site:owner']).length > 0 ? refused() : backup()",
        "missingScopes(principal, ['site:owner']).length > 0 ? refused() : missingScopes(principal, ['content:read'])",
        'packages/server/src/http/writes.ts: route GET /v1/backups/:date derives several gates: ["site:owner"], ["content:read"]',
      ],
      [
        'packages/server/src/http/whole-site.ts',
        "return insufficientScope(['content:read'], metadataUrl)",
        "return insufficientScope(['review:read'], metadataUrl)",
        'packages/server/src/http/whole-site.ts of the release declares no refusedWholeSite whose first check refuses a principal without one scope',
      ],
    ])(
      'reports a release whose gate it cannot derive: %s with %j as %j',
      (path, from, to, problem) => {
        expect(releaseRoutes(withRelease(path, from, to)).problems).toEqual([problem])
      },
    )

    it.each([
      [
        'packages/server/src/http/routes.ts',
        '  if (INDEX.has(c.req.path)) return next()\n',
        '',
        [
          'pinned-release/drift: route GET /v1 has the gate ["content:read"] in the release, not "public"',
        ],
      ],
      [
        'packages/server/src/http/routes.ts',
        'for (const path of INDEX) app.get(path, index)',
        'for (const path of INDEX) app.get(path, (c) => options.protect(c, index))',
        [
          'pinned-release/underived: the gate "public" of route GET /v1 is not one this guard derives from the release: probe a Worker of the release and record the statuses in PROBED_2_4_1',
        ],
      ],
      [
        'packages/server/src/http/admin-api.ts',
        "principal.kind !== 'oauth' ? refused() : handle(c, principal)",
        'handle(c, principal)',
        [
          'pinned-release/underived: the gate "admin" of route GET /v1/admin/me is not one this guard derives from the release: probe a Worker of the release and record the statuses in PROBED_2_4_1',
        ],
      ],
      [
        'packages/server/src/http/routes.ts',
        "app.all('/mcp', serve)",
        "app.all('/mcp', (c) => options.protect(c, (principal) => refusedWholeSite(principal, url) ?? serve(c)))",
        [
          'pinned-release/drift: route ALL /mcp has the gate ["content:read"] in the release, not "protocol"',
          'pinned-release/probed: route ALL /mcp is probed, but the release derives its gate ["content:read"]',
        ],
      ],
    ])(
      'reports a copy whose gates a release with %s changed from %j to %j has not',
      (path, from, to, violation) => {
        expect(
          checkPinnedRelease({
            release: withRelease(path, from, to),
            pinned: file(PINNED, PINNED_TS),
          }).map((found) => `${found.rule}: ${found.message}`),
        ).toEqual(violation)
      },
    )

    it('reports a problem of the release once, however many routes meet it', () => {
      const broken = withRelease(
        'packages/server/src/http/whole-site.ts',
        "return insufficientScope(['content:read'], metadataUrl)",
        "return insufficientScope(['review:read'], metadataUrl)",
      ).map((entry) =>
        entry.path === 'packages/server/src/http/admin-api.ts'
          ? file(
              entry.path,
              `${entry.text}\napp.get('/v1/admin/other', (c) => refusedWholeSite(c))`,
            )
          : entry,
      )
      expect(releaseRoutes(broken).problems).toEqual([
        'packages/server/src/http/whole-site.ts of the release declares no refusedWholeSite whose first check refuses a principal without one scope',
      ])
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
        "  ['GET', '/v1/admin/me', 'admin'],\n",
        '',
        'pinned-release/drift: route GET /v1/admin/me of the release is missing',
      ],
      [
        "[['GET', '/v1']]",
        "[['GET', '/v1'], ['GET', '/v1/other']]",
        'pinned-release/drift: route GET /v1/other is not one of the release',
      ],
      [
        "[['GET', '/v1']]",
        "[['GET', '/v1'], ['GET', '/v1']]",
        'pinned-release/copy: route GET /v1 is listed more than once',
      ],
      [
        "['GET', '/v1/backups/:date', ['site:owner']]",
        "['GET', '/v1/backups/:date', ['content:read']]",
        'pinned-release/drift: route GET /v1/backups/:date has the gate ["site:owner"] in the release, not ["content:read"]',
      ],
      [
        "['GET', '/v1/admin/me', 'admin']",
        "['GET', '/v1/admin/me', 'operation']",
        'pinned-release/drift: route GET /v1/admin/me has the gate "admin" in the release, not "operation"',
      ],
      [
        "['PUT', '/v1/assets', ['media:write']]",
        "['PUT', '/v1/assets', 'protocol']",
        'pinned-release/drift: route PUT /v1/assets has the gate ["media:write"] in the release, not "protocol"',
      ],
      [
        "[['ALL', '/mcp', 'protocol', { initialize: 200, 'tools/call': 403 }]]",
        '[]',
        'pinned-release/underived: the gate "protocol" of route ALL /mcp is not one this guard derives from the release: probe a Worker of the release and record the statuses in PROBED_2_4_1',
      ],
      [
        "'tools/call': 403",
        "'tools/call': 200",
        'pinned-release/probed: the probe of route ALL /mcp does not show the gate "protocol": initialize answered 200 and tools/call 403',
      ],
      [
        "{ initialize: 200, 'tools/call': 403 }",
        '{}',
        'pinned-release/probed: the probe of route ALL /mcp records no status of each request',
      ],
      [
        "['ALL', '/mcp', 'protocol', {",
        "['ALL', '/mcp', 'admin', {",
        'pinned-release/probed: route ALL /mcp is probed as "admin", not "protocol"',
      ],
      [
        "{ initialize: 200, 'tools/call': 403 }]]",
        "{ initialize: 200, 'tools/call': 403 }], ['GET', '/v1/backups/:date', ['site:owner'], { get: 403 }]]",
        'pinned-release/probed: route GET /v1/backups/:date is probed, but the release derives its gate ["site:owner"]',
      ],
      [
        "{ initialize: 200, 'tools/call': 403 }]]",
        "{ initialize: 200, 'tools/call': 403 }], ['ALL', '/mcp/other', 'protocol', { initialize: 200, 'tools/call': 403 }]]",
        'pinned-release/probed: route ALL /mcp/other is probed, but it is not one of TOKEN_ROUTES_2_4_1',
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
