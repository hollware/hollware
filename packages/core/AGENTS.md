# @hollware/core

Contracts, operation specs, schemas and the Markdown pipeline. A spec has no handler: those
live in `packages/server`. Boundary rules for this package:

- No Cloudflare or Workers APIs and no Node-only APIs in `src`: the package must run
  anywhere (Workers, Node, browsers).
- `src` type-checks against the web platform only (`tsconfig.json`: `lib` es2024 and
  webworker, no `types`), so a Node or browser global is a type error. Tests and configs
  type-check through `tests/tsconfig.json`.
- Every test runs in Node and inside workerd (`vitest.workerd.config.ts`).
- Never read `process.env`: configuration arrives as arguments.

Where things are:

- `src/operations/specs.ts`: the operation specs, sorted by name, which is the order in
  which MCP lists the tools. A new operation adds its spec there, its handler in `packages/server/src/ops`, and
  its row in the table of `tests/operations.test.ts`. Inputs are strict objects; outputs are flat
  objects with an `outcome`, whose values match the spec's `outcomes`.
- `src/config/`: the types of `hollware.config.ts`, the `define*` helpers, `resolveConfig`,
  `describeResolvedSite` and the site key rule. Inside `defineCollection`, write contracts as
  plain objects: their `check` then gets the frontmatter type of the schema.
  `defineContract<Frontmatter>` is for a contract shared by collections.
  - `resolveConfig` takes `unknown`, because the config is user code, and throws one
    `ConfigError` and nothing else: a line per problem, `<path>: <message>. <fix>`, and the same
    as `problems` data. A new rule adds its case, with the exact path, message and fix, to the
    tables of `tests/config/*-problems.test.ts`.
  - `auth.ts` resolves the sign-in providers (`resolveAuth`, also for a deployment whose sites live
    in D1) and `access.ts` whom a site lets in without an invitation (`admitsEmail`).
  - A contract takes the id of a built-in one (`BUILT_IN_CONTRACT_IDS`) only if Hollware made
    it (`isBuiltInContract`); a plain object or a copy is refused.
  - A site key is `isSiteKey`, which the CLI uses too. `maxMarkdownBytes` stops at
    `MAX_MARKDOWN_BYTES_CEILING` (768 KiB): a revision row is about 2.3 times the file and the
    store refuses rows over 1.9 MB. `sortBy` names a string with the JSON Schema format `date` or
    `date-time`, because listings sort it as text.
  - `describeResolvedSite(site, { builtInContracts })` makes the `site` of `describe_site` once
    per `ResolvedSite` and per array of built-in descriptions (pass the same array), and freezes
    it. `tests/config/entry.ts` exports the config, contracts and operations modules whole, as
    the package entry does, so a name in two of them fails `vp check`.
- `src/contracts/types.ts` and `src/markdown/types.ts`: the shapes the contracts and the Markdown
  pipeline share with the server.
- `src/tokens.ts`, `src/scopes.ts`, `src/ids.ts` and `src/errors.ts`: the personal token format,
  the scopes, prefixed ULIDs and `HollwareError`. A write asks for the fine scope of its primitive,
  every one of them when it writes two, which a broad scope implies through `IMPLIED`; an implication
  is never removed (`tests/conventions/scopes.test.ts`, and `api/mcp.json` keeps it for
  `scripts/api-check.ts`). `versions:manage` prepares private versions: what readers would see at
  once takes `schema:admin` in the handler, or goes in a ChangeSet.
- `src/markdown/`: the Markdown pipeline. Markdown, not Portable Text or Lexical: agents write prose and diffs stay readable; remark costs too much CPU for a write. `processMarkdown` answers for any
  string and never throws: a file it cannot store comes back as a `size-limit`,
  `frontmatter-syntax` or `comark-parse` violation (`tests/markdown/limits.test.ts`,
  `tests/markdown/frontmatter.test.ts`, `tests/markdown/fuzz.test.ts`).
- Comark and `@comark/html` are imported lazily, the first time a file is processed or rendered,
  so a Worker that only reads never loads them (`tests/markdown/lazy.test.ts`, which lists the
  files of the folder: a new module must be added there).
- `src/markdown/format.ts`: Comark's own writer is the one style of Markdown. `formatMarkdown` writes the
  pipeline's own tree back and keeps it only when that text parses to the same tree, line numbers
  aside, with nothing more left out; else the text as written (`tests/markdown/format.test.ts`).
  The admin's editor writes with `stringifyBody`, so a person and an agent produce the same bytes.
- `src/markdown/analyze.ts` is the one walk that judges a document and extracts its headings,
  links, images, components, words and `disallowed`; `src/markdown/policy.ts` holds the tags, the
  attributes each tag may carry and the URL schemes. Nothing Comark cannot represent is dropped
  silently: raw HTML, unknown components, attributes outside the allowlist, unsafe URLs, braces in
  prose and text after the parameters of a component's opening line each leave a marker or a
  `disallowed` entry. `renderHtml` sanitizes any document before `@comark/html` prints it.
- A change that gives some Markdown another document bumps `PIPELINE_VERSION` and re-pins the
  output of the shared fixtures; `COMARK_VERSION` is bound to the installed package. A Comark
  upgrade re-runs the hostile and braces tests: the parser turns off the markdown-it rule
  `comark_block_yaml` (an alias bomb in a component's YAML props took tens of seconds) and wraps
  `comark_inline_props` by name.
- The parser is built from `comark/core`, which registers no default plugin: never `html`,
  emoji, math or footnotes. Comark's `security` plugin is not used either: it runs before the walk
  of `analyze.ts`, drops attributes without a report and compares tags without regard to case.
- `parser.ts` splits the frontmatter itself, as Comark 0.9 did: it ends at the first line that
  starts with `---`, so a stored file reads the same (`tests/markdown/frontmatter.test.ts`).
- A tight list item's first paragraph carries no line, so Comark unwraps it as the editor's parser
  does; when its words start below the dash it keeps its paragraph and line
  (`tests/markdown/format.test.ts`).
- `src/webhooks.ts` imports nothing: `@hollware/core/webhooks` serves sites whose zod is another
  major (`packages/client/tests/webhooks-entry.test.ts`).
- Tests that process Markdown call `warmUpComark()` from `tests/markdown/support.ts`: the first
  import of Comark in workerd takes seconds. `vp run bench` fails when the p95 CPU time of a
  write of the 2,027-word fixture is over 3 ms. It reads the CPU time of its own thread (`process.threadCpuUsage`), not the wall
  clock, and runs in Node only: workerd's clock moves in steps of a millisecond.
- `src/contracts/`: the runner and the built-in contracts. Unsafe content is refused with a fix, never sanitized in silence: the agent learns from the fix. `runContracts` is
  the one entry: `schema` runs first, and the collection's own contracts run only once it passed,
  with the schema's output; a contract that throws becomes an error of that contract; violations
  come in a fixed order. `write` runs the contracts declared for it, `publish` every contract
  (`tests/contracts/runner.test.ts`).
- Every violation has a non-empty `fix`, which the runner enforces. Fixes are what agents learn
  from: specific, imperative, naming the field and what is allowed; a schema's fix comes from its
  JSON Schema (`src/contracts/schema-fix.ts`).
- `BUILT_IN_CONTRACT_IDS` are reserved. `REFUSAL_CONTRACT_IDS` are the violations that make a
  write `refused` (the pipeline and the store make them, never `runContracts`). The opt-in
  built-ins are `contracts.translationPair()`, `internalLinksResolve()` and `imagesHaveAlt()`;
  `contracts.custom<Frontmatter>(…)` is for yes-or-no rules, and inside `defineCollection` it needs
  the frontmatter type given. `isBuiltInContract` tells Hollware's contracts from a site's own,
  whatever their id (`tests/contracts/describe.test.ts`).
- `contractsHash` is the SHA-256 of the canonical JSON of the input JSON Schemas and the id,
  severity and phases of the contracts of the run: it names rules, not content
  (`tests/contracts/hash.test.ts`).
- A nested entry's path is the slugs of its ancestors and its own in place of `:slug`. Slugs stay
  unique per collection and locale, so a path resolves by its last slug and any older path of the
  entry redirects; parent and position are structure, set by `move_entry`, not frontmatter
  (`tests/markdown/routes.test.ts`, `packages/server/tests/ops/tree.workerd.test.ts`).
