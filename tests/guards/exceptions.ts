export interface Exception {
  value: string
  reason: string
}

export interface ExceptionList {
  max: number
  entries: readonly Exception[]
}

export const MISSING_DOC_PATHS: ExceptionList = {
  max: 4,
  entries: [
    {
      value: 'CLAUDE.md',
      reason: 'Named only to say that it must never exist (guard `no-claude-md`).',
    },
    {
      value: 'action.yml',
      reason: 'The metadata file of a third-party action, read at its pinned commit.',
    },
    {
      value: 'publish-plan.json',
      reason: 'Written by the pack job of release.yml at run time and never committed.',
    },
    {
      value: 'changesets/action/pack',
      reason: 'A GitHub action reference (owner/repo/subpath), not a path of this repository.',
    },
  ],
}

export const ZIZMOR_IGNORES: ExceptionList = {
  max: 1,
  entries: [
    {
      value: '.github/workflows/ci.yml#zizmor: ignore[use-trusted-publishing]',
      reason:
        'pkg.pr.new previews are published to pkg.pr.new, not to npm, so trusted publishing does not apply.',
    },
  ],
}

export const VIRTUAL_IMPORTS: ExceptionList = {
  max: 1,
  entries: [
    {
      value: 'examples/react-router-blog/workers/app.ts#virtual:react-router/server-build',
      reason:
        'The Worker entry that React Router documents for Cloudflare imports the server build that its Vite plugin makes of the routes; there is no way to write that file without it.',
    },
  ],
}

export interface TestRunner {
  dir: string
  task: string
  reason: string
}

export interface TestRunnerList {
  max: number
  entries: readonly TestRunner[]
}

export const OTHER_TEST_RUNNERS: TestRunnerList = {
  max: 3,
  entries: [
    {
      dir: 'tests/acceptance/',
      task: 'test:acceptance',
      reason: 'Stage acceptance suites run with `vp run test:acceptance` (arrives in v0.1).',
    },
    {
      dir: 'tests/conformance/',
      task: 'test:conformance',
      reason: 'The MCP conformance suite runs with `vp run test:conformance` (arrives in v0.1).',
    },
    {
      dir: 'tests/e2e/',
      task: 'e2e:admin',
      reason:
        'The admin runs in Chromium under Playwright, with `vp run e2e:admin` (arrives in v0.3).',
    },
  ],
}

export const TABLES_WITHOUT_SITE: ExceptionList = {
  max: 7,
  entries: [
    {
      value: '_hollware_meta',
      reason:
        'Created by the shipped migration 0000_init.sql, which is never edited: metadata of the deployment, not of a site.',
    },
    { value: 'sites', reason: 'The table that `site_id` points at: its id is the site.' },
    {
      value: 'users',
      reason:
        'A user belongs to the deployment and may work on several sites; the tokens carry the site.',
    },
    {
      value: 'passkeys',
      reason:
        'A person signs in to the deployment, not to a site (v0.4, maintainer, 2026-10-15): one passkey for every site they are a member of.',
    },
    {
      value: 'sessions',
      reason:
        "A session is the signed-in person, across sites (v0.4); the site of a request is the grant's or the token's.",
    },
    {
      value: 'auth_challenges',
      reason: 'A sign-in has no site (v0.4); a registration names its invitation, which has one.',
    },
    {
      value: 'identities',
      reason:
        "An account of a sign-in provider is the person, across sites, as a passkey is (v1.1): the site of a request is the grant's or the token's.",
    },
  ],
}

export const TABLES_WITHOUT_SHARED_COLUMNS: ExceptionList = {
  max: 1,
  entries: [
    {
      value: '_hollware_meta',
      reason:
        'Created by the shipped migration 0000_init.sql, which is never edited: a key and a value.',
    },
  ],
}

export const INVISIBLE_CHARACTER_FILES: ExceptionList = {
  max: 1,
  entries: [
    {
      value: 'tests/fixtures/content/hostile/bom.md',
      reason:
        'A fixture that starts with a byte order mark on purpose: the Markdown pipeline must remove it.',
    },
  ],
}

export const ADMIN_TEXT_LITERALS: ExceptionList = {
  max: 0,
  entries: [],
}

export const WEB_TEXT_LITERALS: ExceptionList = {
  max: 1,
  entries: [
    {
      value: 'Hollware',
      reason: 'The name of the product, the title of the header in every language.',
    },
  ],
}

export const OPERATIONS_WITHOUT_ADMIN: ExceptionList = {
  max: 0,
  entries: [],
}

export const WORKERS_WITHOUT_EVENTS: ExceptionList = {
  max: 2,
  entries: [
    {
      value: 'packages/server/cloudflare.config.ts',
      reason:
        'Never deployed: the tests of the server run under it and call its scheduled and queue handlers themselves.',
    },
    {
      value: 'tests/conformance/worker/cloudflare.config.ts',
      reason:
        'Never deployed: the MCP conformance suite runs against it under wrangler dev and calls no scheduled or queued work.',
    },
  ],
}

export const DOC_REF_FILES: ExceptionList = {
  max: 1,
  entries: [
    {
      value: '**/CHANGELOG.md',
      reason: 'Generated release history: it keeps what each release said when it shipped.',
    },
  ],
}

export const DERIVED_EXPECTED: ExceptionList = {
  max: 9,
  entries: [
    {
      value:
        'packages/core/tests/markdown/format.test.ts > writes the bytes the editor writes > canonicalMarkdown \u00d71',
      reason:
        "formatMarkdown and canonicalMarkdown share one formatter, so this holds only the trees they hand it to each other: the pipeline's tree against the format parser's, over the whole corpus. The formatter's own bytes are pinned to literals in the same file.",
    },
    {
      value:
        'packages/server/tests/db/list-plans.workerd.test.ts > send the statement whose plan is read for $name > listEntriesQuery \u00d71',
      reason:
        "The store must send the very statement whose query plan this file reads: the planner's SQL is the reference, and its plan is pinned to literals in the same file.",
    },
    {
      value:
        'packages/server/tests/db/list-plans.workerd.test.ts > send the statement whose plan is read for the translations of a group in the %s view > listTranslationsQuery \u00d71',
      reason:
        "The store must send the very statement whose query plan this file reads: the planner's SQL is the reference, and its plan is pinned to literals in the same file.",
    },
    {
      value:
        'packages/server/tests/db/where-plan.workerd.test.ts > is the statement listEntries sends, after it checks the fields are ready > indexedListQuery \u00d71',
      reason:
        "The store must send the very statement whose query plan this file reads: the planner's SQL is the reference, and its plan is pinned to literals in the same file.",
    },
    {
      value:
        'packages/server/tests/ops/changeset-generations.workerd.test.ts > takes one more with each change in it, and hashes what the ChangeSet does > generationHash \u00d73',
      reason:
        'The generation of a ChangeSet must hash the items it holds, whose entry ids the run creates: generationHash is pinned to literals in packages/core/tests/generations.test.ts, and here it is the reference for items no literal can name.',
    },
    {
      value:
        'packages/server/tests/ops/changeset-generations.workerd.test.ts > hashes an entry born in the ChangeSet with its place > generationHash \u00d71',
      reason:
        'The generation of a ChangeSet must hash the items it holds, whose entry ids the run creates: generationHash is pinned to literals in packages/core/tests/generations.test.ts, and here it is the reference for items no literal can name.',
    },
    {
      value:
        'packages/server/tests/ops/changeset-generations.workerd.test.ts > reads again when a change lands while the items are read, and gives up after three > generationHash \u00d71',
      reason:
        'The generation of a ChangeSet must hash the items it holds, whose entry ids the run creates: generationHash is pinned to literals in packages/core/tests/generations.test.ts, and here it is the reference for items no literal can name.',
    },
    {
      value:
        'scripts/pre-push.test.ts > signs the tree once the checks pass, sends the note, and then pushes the tree with no check > localChecks \u00d71',
      reason:
        'The note must list exactly the checks of check:local, which localChecks reads from vite.config.ts: localChecks is pinned on a fixture config in the same file, and a literal here would copy the list of checks.',
    },
    {
      value:
        'tests/ci/verify-local-checks.test.ts > refuses an attestation that lacks a check of check:local, or adds one > localChecks \u00d71',
      reason:
        'The verifier must name the check of check:local a note lacks, which localChecks reads from vite.config.ts: a literal here would copy the list of checks.',
    },
  ],
}

export const MCP_DIRECTORY: ExceptionList = {
  max: 15,
  entries: [
    {
      value: '/mcp size instructions ≤3681',
      reason:
        'Written before the cap: 3,681 bytes on the whole workflow of /mcp, which may not grow, to be cut to 2,048 by moving detail into the descriptions of the tools.',
    },
    {
      value: '/mcp returns comment_review ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns create_changeset ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns create_site ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns disconnect_analytics ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns port_change ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns record_evidence ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns reject_review ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns request_changes ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns restore_site ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns rollback_release ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns update_asset ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp returns validate ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp/editorial returns commit_change ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
    {
      value: '/mcp/editorial returns open_change ×1',
      reason:
        'Written before the guard: the description says what the tool does but not what it answers; to be rewritten with what it answers.',
    },
  ],
}

function byValue(list: TestRunnerList): ExceptionList {
  return {
    max: list.max,
    entries: list.entries.map((entry) => ({ value: entry.dir, reason: entry.reason })),
  }
}

export const EXCEPTION_LISTS: Readonly<Record<string, ExceptionList>> = {
  MISSING_DOC_PATHS,
  ZIZMOR_IGNORES,
  VIRTUAL_IMPORTS,
  OTHER_TEST_RUNNERS: byValue(OTHER_TEST_RUNNERS),
  TABLES_WITHOUT_SITE,
  TABLES_WITHOUT_SHARED_COLUMNS,
  INVISIBLE_CHARACTER_FILES,
  ADMIN_TEXT_LITERALS,
  WEB_TEXT_LITERALS,
  OPERATIONS_WITHOUT_ADMIN,
  WORKERS_WITHOUT_EVENTS,
  DOC_REF_FILES,
  DERIVED_EXPECTED,
  MCP_DIRECTORY,
}

export function exceptionValues(list: ExceptionList): string[] {
  return list.entries.map((entry) => entry.value)
}
