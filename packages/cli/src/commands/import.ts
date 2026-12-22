import {
  assetIdOf,
  EXTENSIONS,
  isRefusal,
  createDraft,
  describeSite,
  getAsset,
  getChangeset,
  getEntry,
  isPersonalToken,
  moveEntry,
  publish,
  schemas,
  updateDraft,
  updateAsset,
  uploadAsset,
  validate,
} from '@hollware/core'
import { Buffer } from 'node:buffer'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type * as z from 'zod'
import { parseFlags } from '../args.ts'
import { CliError, UsageError } from '../errors.ts'
import { printable } from '../format.ts'
import { readCorpus, type ContentFile, type Corpus } from '../import/corpus.ts'
import { translationGroupIn } from '../import/frontmatter-values.ts'
import {
  corpusFromNotion,
  NotionReadError,
  withCustomEmojis,
  type NotionLoader,
  type NotionOptions,
  type ReadRecords,
} from '../import/from-notion.ts'
import { corpusFromNuxtContent, type NuxtContentOptions } from '../import/from-nuxt-content.ts'
import { localImages, type LocalImages } from '../import/local-images.ts'
import {
  keyOf,
  MANIFEST_FILE,
  readManifest,
  recordOf,
  sha256,
  writeManifest,
  type Exported,
  type Manifest,
} from '../import/manifest.ts'
import { openSession, ToolFailure, type Session } from '../import/session.ts'
import type { Io } from '../io.ts'
import { readVersion } from '../version.ts'
import { pinned, pinVersion, type Pinned } from '../content-version.ts'

export const IMPORT_USAGE = [
  'Usage: hollware import <directory> --url <hollware url> (--token-file <file> | token on stdin)',
  '                       [--publish | --changeset <id>] [--dry-run] [--from markdown | nuxt-content]',
  '                       [--content-version <key>]',
  '       hollware import --from notion --root <page> --collection <name> --url <hollware url>',
  '',
  'Sends the Markdown files of a directory to a running Hollware over MCP, as drafts. The files',
  'are <directory>/<collection>/<locale>/<slug>.md; in a nested collection, a file in a folder',
  'goes under the entry of that folder, as <locale>/billing/refunds.md under billing.md. Every file',
  'is validated first: if one would be refused, nothing is written. Running it again changes',
  'nothing: an entry that is already there with the same Markdown is "unchanged". Each write',
  'names itself by its content (idempotencyKey), so a retry after a lost answer writes nothing twice.',
  '',
  'A directory that "hollware export" wrote has _export.json, the ids and revisions it exported.',
  'Then a file that is as exported is "unchanged" and nothing is sent for it; an edited one is',
  'written on the revision exported, so its sections keep their ids. If the site changed that',
  'entry since the export, the file is "in conflict" and nothing is written over the site: export',
  'again, carry your edits over and import that. Each import writes back into _export.json the',
  'revision it wrote of each file, the new ones too (with --changeset, the one in the ChangeSet),',
  'so you keep editing and import again; a file in conflict keeps what it had. The ids are of the',
  'site exported: into another site, the files are imported as new Markdown and _export.json stays',
  'as it is. A directory without one gets none: its Markdown goes in by collection, locale and slug.',
  'An export of one version of a collection records it in _export.json, and its import writes to',
  'that version, never to another.',
  '',
  'Options:',
  '  --url <url>          The address of your Hollware, such as https://cms.example.com (MCP is at <url>/mcp)',
  '  --token-file <file>  A file with a personal token; without it, the token is read from stdin',
  '  --publish            Then publish the entries that have unpublished changes, acknowledging no warnings',
  '  --changeset <id>     Write into this open ChangeSet (chs_…, "hollware changeset create" opens one):',
  '                       the site sees nothing until a person activates it. A new entry goes at the',
  '                       root, so a new file in a folder of a nested collection is refused',
  '  --dry-run            Only validate: write nothing, publish nothing',
  '  --content-version <key>  In a collection with versions, the version to write to, by key, never',
  '                       an alias: required there, with that collection alone, unless _export.json',
  '                       names it',
  '  --from <source>      What the directory is: markdown (the default), or the content/ of a',
  '                       Nuxt Content site; notion reads a public Notion page and its subpages',
  '                       nuxt-content and notion are removed in Hollware 3: an agent migrates',
  '                       that content over MCP',
  '  --collection <name>  nuxt-content, notion: the collection its pages go to',
  '  --locale <code>      nuxt-content, notion: the locale of every page (default en)',
  '  --locale-dirs        nuxt-content: the first folder of each page is its locale',
  '  --group-field <name> nuxt-content: the field of a translation group (default',
  '                       translationGroup)',
  '  --public-dir <dir>   nuxt-content: upload the images the pages show by path, /x.webp from this',
  "                       folder and x.webp from the page's, and write asset:ast_… in their place",
  '  --root <page>        notion: the id or the address of the top page',
  '  --section-field <f>  notion: the field of the section of a page (default section)',
  '  --sections <from>    notion: what names the section: pages, the title of the top page above it',
  '                       (the default), or headings, the heading above that page on the root',
  '  --order-field <f>    notion: the field of its place among its siblings, from 1 (default order)',
  '                       In a nested collection, each page goes under its parent instead, the',
  '                       pages below the root at the root, in their order, with no order field and',
  '                       a section only on those, with --sections headings',
  '  --skip-root          notion: import the pages below the root, not the root itself; a link to',
  '                       the root points at the route of the collection without a slug',
  '  --callouts <mode>    notion: components (::callout, the default) or alerts (> [!NOTE])',
  '  --toggles <mode>     notion: details (::details, the default) or flatten (a bold line)',
  '  --slug-map <file>    notion: a JSON object of page id to slug, which wins over the title',
  '  --id-map <file>      notion: writes the page id to collection, locale and slug of each entry',
  '  --report <file>      notion: writes what each page lost or changed on the way',
  '  --help               Show this help',
  '',
  'The token needs content:read and content:write, and content:publish for --publish: without it,',
  'each entry asks for a review, which a person who may publish approves in the admin.',
].join('\n')

type Violation = z.output<typeof schemas.violation>
type Verdict = z.output<typeof schemas.verdict>
type EntrySummary = z.output<typeof schemas.entrySummary>

export async function importContent(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...argv],
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      'token-file': { type: 'string' },
      publish: { type: 'boolean' },
      changeset: { type: 'string' },
      'content-version': { type: 'string' },
      'dry-run': { type: 'boolean' },
      from: { type: 'string' },
      collection: { type: 'string' },
      locale: { type: 'string' },
      'locale-dirs': { type: 'boolean' },
      'group-field': { type: 'string' },
      'public-dir': { type: 'string' },
      root: { type: 'string' },
      'section-field': { type: 'string' },
      'order-field': { type: 'string' },
      sections: { type: 'string' },
      'skip-root': { type: 'boolean' },
      callouts: { type: 'string' },
      toggles: { type: 'string' },
      'slug-map': { type: 'string' },
      'id-map': { type: 'string' },
      report: { type: 'string' },
      help: { type: 'boolean' },
    },
  })
  if (values.help === true) {
    io.out(IMPORT_USAGE)
    return 0
  }
  const from = values.from ?? 'markdown'
  if (from !== 'markdown' && from !== 'nuxt-content' && from !== 'notion') {
    throw new UsageError(`--from takes markdown, nuxt-content or notion, not "${printable(from)}".`)
  }
  const changeset = values.changeset
  if (changeset !== undefined && !schemas.changesetId.safeParse(changeset).success) {
    throw new UsageError(
      `--changeset takes the id of an open ChangeSet, chs_ and 26 characters, not "${printable(changeset)}": "hollware changeset create <title>" opens one.`,
    )
  }
  if (changeset !== undefined && values.publish === true) {
    throw new UsageError(
      '--changeset and --publish do not go together: a ChangeSet goes live when a person activates it.',
    )
  }
  const notionFlags = NOTION_FLAGS.filter((flag) => values[flag] !== undefined)
  if (from !== 'notion' && notionFlags.length > 0) {
    throw new UsageError(`--${notionFlags[0] ?? 'root'} is for --from notion.`)
  }
  if (from === 'notion') {
    return importNotion(io, positionals, {
      url: values.url,
      tokenFile: values['token-file'],
      root: values.root,
      collection: values.collection,
      locale: values.locale ?? 'en',
      sectionField: values['section-field'] ?? 'section',
      orderField: values['order-field'] ?? 'order',
      sections: values.sections ?? 'pages',
      skipRoot: values['skip-root'] === true,
      callouts: values.callouts ?? 'components',
      toggles: values.toggles ?? 'details',
      slugMap: values['slug-map'],
      idMap: values['id-map'],
      report: values.report,
      publish: values.publish === true,
      changeset,
      contentVersion: values['content-version'],
      dryRun: values['dry-run'] === true,
    })
  }
  if (from !== 'nuxt-content' && values['public-dir'] !== undefined) {
    throw new UsageError('--public-dir is for --from nuxt-content.')
  }
  if (from === 'nuxt-content' && values.collection === undefined) {
    throw new UsageError('--from nuxt-content needs --collection: the collection its pages go to.')
  }
  const [directory, ...extra] = positionals
  if (directory === undefined || extra.length > 0) {
    throw new UsageError('import takes one directory: hollware import <directory> --url <url>.')
  }
  if (values.url === undefined) {
    throw new UsageError(
      '--url is required: the address of your Hollware, such as https://cms.example.com.',
    )
  }
  const endpoint = mcpEndpoint(values.url)
  if (from === 'nuxt-content') deprecated(io, from)
  const root = resolve(io.cwd, directory)
  if (!isDirectory(root)) throw new CliError(`${directory} is not a directory.`)
  const publicDir =
    values['public-dir'] === undefined ? undefined : resolve(io.cwd, values['public-dir'])
  if (publicDir !== undefined && !isDirectory(publicDir)) {
    throw new CliError(`${values['public-dir']} is not a directory.`)
  }
  const found = publicDir === undefined ? undefined : localImages(publicDir)
  const corpus = await sourceOf(from, root, {
    collection: values.collection ?? '',
    locale: values.locale ?? 'en',
    localeDirs: values['locale-dirs'] === true,
    groupField: values['group-field'] ?? 'translationGroup',
    ...(found === undefined ? {} : { images: { found, shown: values['public-dir'] ?? '' } }),
  })
  const read = from === 'markdown' ? readManifest(root, directory) : undefined
  const token = await readToken(io, values['token-file'])
  try {
    return await importFiles({
      io,
      token,
      endpoint,
      directory,
      saved: read === undefined ? undefined : { root, manifest: read },
      changeset,
      contentVersion: values['content-version'],
      early: corpus,
      load: () =>
        Promise.resolve({
          corpus,
          images: found === undefined ? manifestImages(root, directory) : pendingOf(found),
        }),
      publish: values.publish === true,
      dryRun: values['dry-run'] === true,
    })
  } catch (error) {
    throw withoutToken(error, token)
  }
}

const NOTION_FLAGS = [
  'root',
  'section-field',
  'order-field',
  'sections',
  'skip-root',
  'callouts',
  'toggles',
  'slug-map',
  'id-map',
  'report',
] as const

const FIELD = /^[A-Za-z_][\w-]*$/

interface NotionFlags {
  url: string | undefined
  tokenFile: string | undefined
  root: string | undefined
  collection: string | undefined
  locale: string
  sectionField: string
  orderField: string
  sections: string
  skipRoot: boolean
  callouts: string
  toggles: string
  slugMap: string | undefined
  idMap: string | undefined
  report: string | undefined
  publish: boolean
  changeset: string | undefined
  contentVersion: string | undefined
  dryRun: boolean
}

function deprecated(io: Io, from: 'notion' | 'nuxt-content'): void {
  io.err(
    `hollware import --from ${from} is deprecated and removed in Hollware 3: an agent migrates that content over MCP.`,
  )
}

async function importNotion(
  io: Io,
  positionals: readonly string[],
  flags: NotionFlags,
): Promise<number> {
  if (positionals.length > 0) {
    throw new UsageError('--from notion takes no directory: --root names the Notion page.')
  }
  if (flags.root === undefined) {
    throw new UsageError('--from notion needs --root: the id or the address of the top page.')
  }
  if (flags.collection === undefined) {
    throw new UsageError('--from notion needs --collection: the collection its pages go to.')
  }
  if (flags.callouts !== 'components' && flags.callouts !== 'alerts') {
    throw new UsageError(
      `--callouts takes components or alerts, not "${printable(flags.callouts)}".`,
    )
  }
  if (flags.sections !== 'pages' && flags.sections !== 'headings') {
    throw new UsageError(`--sections takes pages or headings, not "${printable(flags.sections)}".`)
  }
  if (flags.toggles !== 'details' && flags.toggles !== 'flatten') {
    throw new UsageError(`--toggles takes details or flatten, not "${printable(flags.toggles)}".`)
  }
  for (const [flag, field] of [
    ['--section-field', flags.sectionField],
    ['--order-field', flags.orderField],
  ] as const) {
    if (!FIELD.test(field) || field === 'title') {
      throw new UsageError(
        `${flag} takes the name of a frontmatter field other than title, not "${printable(field)}".`,
      )
    }
  }
  if (flags.url === undefined) {
    throw new UsageError(
      '--url is required: the address of your Hollware, such as https://cms.example.com.',
    )
  }
  const endpoint = mcpEndpoint(flags.url)
  deprecated(io, 'notion')
  const slugMap = flags.slugMap === undefined ? {} : readSlugMap(io, flags.slugMap)
  const { callouts, toggles, collection, sections, skipRoot } = flags
  const token = await readToken(io, flags.tokenFile)
  try {
    return await importFiles({
      io,
      token,
      endpoint,
      directory: 'Notion',
      saved: undefined,
      changeset: flags.changeset,
      contentVersion: flags.contentVersion,
      early: undefined,
      load: async (session, out) => {
        const loaded = await corpusFromNotion({
          root: flags.root ?? '',
          collection,
          locale: flags.locale,
          sectionField: flags.sectionField,
          orderField: flags.orderField,
          sections,
          skipRoot,
          callouts,
          toggles,
          slugMap,
          target: await targetOf(session, collection, flags.locale),
          loader: io.notion ?? (await notionLoader()),
          download: io.download ?? ((url) => fetch(url)),
        }).catch((error: unknown) => {
          if (!(error instanceof NotionReadError)) throw error
          throw new CliError(
            `could not read the Notion page ${printable(error.pageId)}: ${printable(error.reason)}. Check --root, and that the page is shared to the web.`,
          )
        })
        if (flags.idMap !== undefined) writeJson(io, flags.idMap, loaded.ids)
        if (flags.report !== undefined) writeJson(io, flags.report, loaded.report)
        const noted = loaded.report.filter((page) => page.notes.length > 0).length
        out(
          `Read ${count(loaded.report.length, 'Notion page')}: ${noted} with notes${flags.report === undefined ? (noted === 0 ? '' : ' (--report <file> lists them)') : ` (in ${flags.report})`}, ${count(loaded.images.length, 'image')}.`,
        )
        return {
          corpus: loaded.corpus,
          images:
            loaded.images.length === 0
              ? undefined
              : {
                  from: 'from Notion',
                  list: loaded.images.map((image) => ({
                    name: image.filename,
                    key: image.key,
                    filename: image.filename,
                    alt: image.alt,
                    data: () => Buffer.from(image.bytes),
                  })),
                },
        }
      },
      publish: flags.publish,
      dryRun: flags.dryRun,
    })
  } catch (error) {
    throw withoutToken(error, token)
  }
}

async function notionLoader(): Promise<NotionLoader> {
  const { NotionAPI } = await import('notion-client')
  const api = new NotionAPI()
  const read: ReadRecords = (table, ids) =>
    api.fetch({
      endpoint: 'syncRecordValuesMain',
      body: { requests: ids.map((id) => ({ table, id, version: -1 })) },
    })
  return {
    getPage: async (id) =>
      withCustomEmojis(
        await api.getPage(id, { fetchCollections: false, signFileUrls: true }),
        read,
      ),
  }
}

async function targetOf(
  session: Session,
  collection: string,
  locale: string,
): Promise<NotionOptions['target']> {
  const { site } = await session.call(describeSite, {})
  const found = site.collections.find((one) => one.name === collection)
  if (found === undefined) {
    throw new CliError(
      `the site has no collection ${printable(collection)}: it has ${site.collections.map((one) => printable(one.name)).join(', ') || 'none'}.`,
    )
  }
  return {
    components: found.components.map((one) => one.name),
    route: found.routes[locale],
    maxDepth: found.nesting?.maxDepth ?? null,
  }
}

function readSlugMap(io: Io, file: string): Record<string, string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(resolve(io.cwd, file), 'utf8'))
  } catch (error) {
    throw new CliError(
      `could not read --slug-map ${file}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CliError(`--slug-map ${file} is not a JSON object of Notion page id to slug.`)
  }
  const map: Record<string, string> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') {
      throw new CliError(`--slug-map ${file} gives ${printable(key)} a slug that is not a string.`)
    }
    map[key] = value
  }
  return map
}

function writeJson(io: Io, file: string, value: unknown): void {
  writeFileSync(resolve(io.cwd, file), `${JSON.stringify(value, null, 2)}\n`)
}

export function withoutToken(error: unknown, token: string): CliError {
  if (error instanceof CliError) return new CliError(redact(error.message, token))
  const reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ')
  return new CliError(
    `unexpected error: ${redact(printable(reason.slice(0, 300)), token)}. This is a bug in hollware: please report it at https://github.com/hollware/hollware/issues.`,
  )
}

function sourceOf(
  from: 'markdown' | 'nuxt-content',
  root: string,
  options: NuxtContentOptions,
): Promise<Corpus> {
  return Promise.resolve(
    from === 'markdown' ? readCorpus(root) : corpusFromNuxtContent(root, options),
  )
}

export interface PendingImage {
  name: string
  key: string
  filename: string
  alt: string
  alts?: Readonly<Record<string, string>>
  data: () => Buffer<ArrayBuffer>
  planned?: { digest: string; id: string }
}

interface Images {
  from: string
  list: PendingImage[]
}

interface Loaded {
  corpus: Corpus
  images: Images | undefined
}

interface Saved {
  root: string
  manifest: Manifest
}

interface Plan {
  io: Io
  token: string
  endpoint: URL
  directory: string
  saved: Saved | undefined
  changeset: string | undefined
  contentVersion: string | undefined
  early: Corpus | undefined
  load: (session: Session, out: (message: string) => void) => Promise<Loaded>
  publish: boolean
  dryRun: boolean
}

async function importFiles({
  io,
  token,
  endpoint,
  directory,
  saved: given,
  changeset: asked,
  contentVersion,
  early,
  load,
  publish: publishToo,
  dryRun,
}: Plan): Promise<number> {
  const out = (message: string): void => io.out(redact(message, token))

  if (early !== undefined) checkCorpus(early, directory, out)
  const connected = await openSession(endpoint, token, readVersion())
  try {
    const { corpus, images } = await load(connected, out)
    if (early === undefined) checkCorpus(corpus, directory, out)
    const { site } = await connected.call(describeSite, {})
    const version = versionOf(site.collections, corpus.files, given?.manifest, contentVersion)
    const session = pinned(connected, version)
    const nested = await checkNesting(session, site.collections, corpus.files)
    const saved = given === undefined ? undefined : ofThisSite(site.key, given, directory, out)
    const manifest = saved?.manifest
    const changeset = asked === undefined ? undefined : await openChangeset(session, asked)
    if (dryRun && images) out(`Would upload ${count(images.list.length, 'image')} ${images.from}.`)
    const planned = new Map<string, string>()
    for (const image of images?.list ?? []) {
      const digest = sha256(image.data())
      const legacy = 'ast_' + digest.slice(0, 26)
      const { asset } = await session.call(getAsset, { id: legacy })
      image.planned = {
        digest,
        id: asset?.sha256 === digest ? legacy : await assetIdOf(site.key, digest),
      }
      planned.set(image.key, image.planned.id)
    }
    const files = withAssetIds(corpus.files, planned)
    const checks = await claimedOnce(await validateAll(session, files, changeset), site.collections)
    if (changeset !== undefined) checkRoots(checks, changeset)
    if (dryRun) out(dryRunReport(checks))
    const refused = checks.filter(
      (check) => check.refusals.length > 0 || check.failure !== undefined,
    )
    if (refused.length > 0) throw new CliError(refusalReport(refused, checks.length, dryRun))
    if (dryRun) {
      out(
        `Dry run: ${count(checks.length, 'file')} validated, none would be refused. Nothing was written.`,
      )
      return 0
    }
    await uploadImages(session, images, changeset, out)
    out(`Validated ${count(checks.length, 'file')}: none would be refused.`)

    const synced = new Map<string, Exported>()
    let drafts: Drafts
    try {
      drafts = await writeDrafts(session, files, out, checks, {
        manifest,
        changeset,
        version,
        synced,
      })
    } finally {
      if (saved !== undefined) {
        writeManifest(saved.root, directory, {
          ...saved.manifest,
          entries: { ...saved.manifest.entries, ...Object.fromEntries(synced) },
        })
      }
    }
    out(
      `Drafts: ${drafts.created} created, ${drafts.updated} updated, ${drafts.unchanged} unchanged${drafts.conflicts === 0 ? '' : `, ${drafts.conflicts} in conflict`}${drafts.failed === 0 ? '' : `, ${drafts.failed} failed`}.`,
    )
    if (drafts.failed > 0 || drafts.conflicts > 0) {
      const unpublished = publishToo ? ' Nothing was published.' : ''
      throw new CliError(
        [
          ...(drafts.failed === 0
            ? []
            : [
                `${count(drafts.failed, 'file')} could not be imported (see above).${unpublished} Fix ${drafts.failed === 1 ? 'it' : 'them'} and run the import again: what is already there stays unchanged.`,
              ]),
          ...(drafts.conflicts === 0
            ? []
            : [
                `${count(drafts.conflicts, 'entry', 'entries')} changed on the site since the export, so nothing was written over ${drafts.conflicts === 1 ? 'it' : 'them'} (see above).${drafts.failed === 0 ? unpublished : ''} Export again into a new directory, carry your edits over to its files and import that.`,
              ]),
        ].join(' '),
      )
    }
    if (changeset !== undefined) {
      out(
        `Wrote into the ChangeSet ${changeset}: the site sees nothing of it until a person activates it in the admin.`,
      )
      return 0
    }
    const arranged = await arrange(session, drafts.entries, nested, out)
    if (arranged.moved > 0 || arranged.failed > 0) {
      out(
        `Tree: ${arranged.moved} moved${arranged.failed === 0 ? '' : `, ${arranged.failed} could not move`}.`,
      )
    }
    if (arranged.failed > 0) {
      throw new CliError(
        `${count(arranged.failed, 'entry', 'entries')} could not go to its place in the tree (see above).${publishToo ? ' Nothing was published.' : ''} Run the import again once what blocked ${arranged.failed === 1 ? 'it' : 'them'} is fixed.`,
      )
    }
    if (!publishToo) return 0

    const toPublish = drafts.entries.filter((imported) => imported.summary.hasUnpublishedChanges)
    const published = await publishAll(session, toPublish, out)
    out(
      `Publishing: ${published.published} published, ${published.needsAcknowledgement} need acknowledgement, ${published.blocked} blocked${published.reviews === 0 ? '' : `, ${published.reviews} asked for review`}${published.other === 0 ? '' : `, ${published.other} failed`}.`,
    )
    const problems = published.needsAcknowledgement + published.blocked + published.other
    if (problems > 0) {
      throw new CliError(
        `${count(problems, 'entry', 'entries')} not published: warnings are never acknowledged here, and errors block publishing. Fix the content and run the import again with --publish: what is already published is skipped.`,
      )
    }
    return 0
  } finally {
    await connected.close()
  }
}

type Described = z.output<typeof schemas.collectionDescription>

function versionOf(
  collections: readonly Described[],
  files: readonly ContentFile[],
  manifest: Manifest | undefined,
  asked: string | undefined,
): Pinned | undefined {
  const exported = manifest?.contentVersion?.key
  if (asked !== undefined && exported !== undefined && asked !== exported) {
    throw new CliError(
      `the export is of the version ${printable(exported)}, not ${printable(asked)}: its ids are of ${printable(exported)}. Import it without --content-version, or export ${printable(asked)} into a new directory. Nothing was sent.`,
    )
  }
  const names = new Set(files.map((file) => file.collection))
  return pinVersion(
    collections.filter((collection) => names.has(collection.name)),
    asked ?? exported,
    false,
  )
}

function ofThisSite(
  key: string,
  saved: Saved,
  directory: string,
  out: (message: string) => void,
): Saved | undefined {
  if (key === saved.manifest.site) return saved
  out(
    `${printable(directory)}/${MANIFEST_FILE} is of the site ${printable(saved.manifest.site)}, and this is ${printable(key)}: its files go in as new Markdown, by collection, locale and slug, and it stays as it is.`,
  )
  return undefined
}

async function openChangeset(session: Session, id: string): Promise<string> {
  if (!(await session.has(getChangeset.name))) {
    throw new CliError(
      'this Hollware has no ChangeSets yet: update it, or import without --changeset.',
    )
  }
  const answer = await session.call(getChangeset, { id })
  if (answer.changeset === undefined) {
    throw new CliError(
      `there is no ChangeSet ${id} in this site: "hollware changeset list" shows the open ones. Nothing was sent.`,
    )
  }
  if (answer.changeset.status !== 'open') {
    throw new CliError(
      `the ChangeSet ${id} is ${answer.changeset.status}, and takes no more changes: "hollware changeset create <title>" opens another. Nothing was sent.`,
    )
  }
  return id
}

async function claimedOnce(checks: Check[], collections: readonly Described[]): Promise<Check[]> {
  const fields = new Map(collections.map((one) => [one.name, one.translationGroupField] as const))
  const claims = new Map<string, Check[]>()
  for (const check of checks) {
    const field = fields.get(check.file.collection) ?? null
    const group = field === null ? null : await translationGroupIn(check.file.markdown, field)
    if (field === null || group === null) continue
    const key = JSON.stringify([check.file.collection, check.file.locale, group])
    claims.set(key, [...(claims.get(key) ?? []), check])
  }
  for (const [key, claimants] of claims) {
    if (claimants.length < 2) continue
    const [collection = '', locale = '', group = ''] = JSON.parse(key) as string[]
    for (const check of claimants) {
      const others = claimants.filter((one) => one !== check).map((one) => one.file.path)
      check.refusals.push({
        contract: 'unique-translation',
        severity: 'error',
        path: `/frontmatter/${fields.get(collection) ?? ''}`,
        message: `${others.join(', ')} claims the translation group ${JSON.stringify(group)} in ${locale} too.`,
        fix: 'Give each file of a locale its own translation group, or import the files one at a time.',
      })
    }
  }
  return checks
}

function checkRoots(checks: readonly Check[], changeset: string): void {
  const nested = checks.filter(
    (check) => check.file.parent !== undefined && check.found?.outcome === 'not_found',
  )
  if (nested.length === 0) return
  throw new CliError(
    [
      `${count(nested.length, 'new file')} would go under a parent, and the ChangeSet ${changeset} creates entries at the root only, so nothing was sent:`,
      ...nested.map((check) => `  ${printable(check.file.path)}`),
      'Import them without --changeset, or move them up to <collection>/<locale>/.',
    ].join('\n'),
  )
}

async function checkNesting(
  session: Session,
  collections: readonly Described[],
  files: readonly ContentFile[],
): Promise<ReadonlySet<string>> {
  if (files.every((file) => file.parent === undefined && file.position === undefined)) {
    return new Set()
  }
  const depths = new Map(
    collections.map((one) => [one.name, one.nesting?.maxDepth ?? null] as const),
  )
  const seen = new Set<string>()
  const problems: string[] = []
  for (const file of files) {
    const at = (slug: string) => `${file.collection}\u0000${file.locale}\u0000${slug}`
    seen.add(at(file.slug))
    if (file.parent === undefined) continue
    const maxDepth = depths.get(file.collection) ?? null
    const levels = file.path.split('/').length - 2
    if (maxDepth === null) {
      problems.push(
        `  ${printable(file.path)}: it is in a folder below its locale, and collection ${printable(file.collection)} is not nested: move it up to ${printable(file.collection)}/${printable(file.locale)}/, or give the collection nesting.`,
      )
      continue
    }
    if (levels > maxDepth) {
      problems.push(
        `  ${printable(file.path)}: it is ${levels} levels deep, and collection ${printable(file.collection)} allows ${maxDepth}: move it nearer the root, or raise its nesting.maxDepth.`,
      )
      continue
    }
    if (seen.has(at(file.parent))) continue
    const there = await session.call(getEntry, {
      collection: file.collection,
      locale: file.locale,
      slug: file.parent,
    })
    if (there.outcome === 'not_found') {
      problems.push(
        `  ${printable(file.path)}: its folder names ${printable(file.parent)}, which is neither a file of the import nor an entry of the site: add ${printable(file.parent)}.md beside the folder, or create it first.`,
      )
    }
  }
  if (problems.length > 0) {
    throw new CliError(
      [
        `${count(problems.length, 'file')} cannot be imported, so nothing was sent:`,
        ...problems,
        'Fix them and run the import again.',
      ].join('\n'),
    )
  }
  return new Set(collections.filter((one) => one.nesting !== undefined).map((one) => one.name))
}

async function arrange(
  session: Session,
  entries: readonly Imported[],
  nested: ReadonlySet<string>,
  out: (message: string) => void,
): Promise<{ readonly moved: number; readonly failed: number }> {
  let moved = 0
  let failed = 0
  const placed = new Map<string, number>()
  const touched = new Set<string>()
  for (const imported of entries) {
    const { file, summary } = imported
    if (!nested.has(file.collection)) continue
    const parent = file.parent ?? null
    const siblings = `${file.collection}\u0000${file.locale}\u0000${parent ?? ''}`
    const index = placed.get(siblings) ?? 0
    placed.set(siblings, index + 1)
    const ordered = file.position !== undefined
    const fits = (entry: { readonly parent: string | null; readonly position: number | null }) =>
      entry.parent === parent && (!ordered || entry.position === index)
    if (!touched.has(siblings) && fits(summary)) continue
    const label = printable(file.path.replace(/\.md$/, ''))
    try {
      const current = await session.call(getEntry, {
        collection: file.collection,
        locale: file.locale,
        slug: file.slug,
      })
      if (current.entry === undefined) throw new ToolFailure('get_entry not_found')
      if (current.entry.id !== summary.id || current.entry.version !== summary.version)
        throw new ToolFailure('the entry changed before it could be moved')
      if (fits(current.entry)) continue
      const answer = await session.call(moveEntry, {
        id: current.entry.id,
        version: current.entry.version,
        ...(current.entry.parent === parent ? {} : { parent }),
        ...(ordered ? { index } : {}),
      })
      if (answer.outcome !== 'moved' && answer.outcome !== 'unchanged') {
        throw new ToolFailure(
          `move_entry ${answer.outcome}${answer.reason === undefined ? '' : ` (${answer.reason})`}`,
        )
      }
      if (
        answer.entry?.id !== summary.id ||
        answer.entry.version !== summary.version + Number(answer.outcome === 'moved')
      )
        throw new ToolFailure('the entry changed while it was moved')
      imported.summary = answer.entry
      touched.add(siblings)
      if (current.entry.parent !== parent)
        touched.add(`${file.collection}\u0000${file.locale}\u0000${current.entry.parent ?? ''}`)
      moved += 1
      out(`moved      ${label}  ${current.entry.id}`)
    } catch (error) {
      if (!(error instanceof ToolFailure)) throw error
      failed += 1
      out(`failed     ${label}  ${error.message}`)
    }
  }
  return { moved, failed }
}

function checkCorpus(corpus: Corpus, directory: string, out: (message: string) => void): void {
  if (corpus.files.length === 0 && corpus.problems.length === 0) {
    throw new CliError(
      `no entries in ${directory}: expected Markdown files at <collection>/<locale>/<slug>.md, such as blog/en/hello.md.`,
    )
  }
  if (corpus.files.length > 0) {
    out(
      `Found ${count(corpus.files.length, 'entry', 'entries')} in ${directory} (${collectionSummary(corpus.files)}).`,
    )
  }
  if (corpus.skipped.length > 0) {
    out(
      `Skipped ${count(corpus.skipped.length, 'Markdown file')} that ${corpus.skipped.length === 1 ? 'is' : 'are'} not at <collection>/<locale>/<slug>.md: ${listSome(corpus.skipped)}.`,
    )
  }
  if (corpus.problems.length > 0) {
    throw new CliError(
      [
        `${count(corpus.problems.length, 'file')} cannot be imported, so nothing was sent:`,
        ...corpus.problems.map((problem) => `  ${printable(problem.path)}: ${problem.reason}`),
        'Fix or remove them and run the import again.',
      ].join('\n'),
    )
  }
}

export function mcpEndpoint(address: string): URL {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new UsageError(
      `invalid --url ${printable(JSON.stringify(address))}: use the address of your Hollware, such as https://cms.example.com.`,
    )
  }
  if (url.username !== '' || url.password !== '') {
    throw new UsageError(
      '--url must not hold a user name or a password: the token comes from --token-file or stdin.',
    )
  }
  if (url.search !== '' || url.hash !== '') {
    throw new UsageError('--url takes the address of Hollware only, without a query or a fragment.')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    throw new UsageError(
      '--url must start with https://, or the token would travel unencrypted. Plain http is accepted only for localhost.',
    )
  }
  const path = withoutTrailingSlashes(url.pathname)
  url.pathname = path.endsWith('/mcp') ? path : `${path}/mcp`
  return url
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  )
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export async function readToken(io: Io, tokenFile: string | undefined): Promise<string> {
  let raw: string | undefined
  let source: string
  if (tokenFile === undefined) {
    raw = await io.readStdin()
    source = 'on stdin'
    if (raw === undefined) {
      throw new UsageError('give the token with --token-file <file>, or pipe it into stdin.')
    }
  } else {
    source = `in ${tokenFile}`
    try {
      raw = readFileSync(resolve(io.cwd, tokenFile), 'utf8')
    } catch (error) {
      throw new CliError(
        `could not read the token file ${tokenFile}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  const token = raw.trim()
  if (!isPersonalToken(token)) {
    throw new CliError(
      `the token ${source} is not a Hollware personal token: it is hw_pat_ followed by 52 characters. "hollware token create" makes one.`,
    )
  }
  return token
}

const TOKEN_SHAPE = /hw_pat_[0-9a-hjkmnp-tv-z]{52}/g

export function redact(text: string, secret: string): string {
  return text.split(secret).join('hw_pat_[redacted]').replace(TOKEN_SHAPE, 'hw_pat_[redacted]')
}

interface Check {
  file: ContentFile
  found: Awaited<ReturnType<typeof findEntry>> | undefined
  verdict: Verdict | undefined
  refusals: Violation[]
  failure: string | undefined
}

function findEntry(session: Session, file: ContentFile, changeset: string | undefined) {
  return session.call(getEntry, {
    collection: file.collection,
    locale: file.locale,
    slug: file.slug,
    formats: ['markdown'],
    ...(changeset === undefined ? {} : { changeset }),
  })
}

async function validateAll(
  session: Session,
  files: readonly ContentFile[],
  changeset: string | undefined,
): Promise<Check[]> {
  const checks: Check[] = []
  for (const file of files) {
    try {
      const found = await findEntry(session, file, changeset)
      const id = found.entry?.id
      const answer = await session.call(validate, {
        collection: file.collection,
        locale: file.locale,
        slug: file.slug,
        markdown: file.markdown,
        ...(id === undefined ? {} : { id }),
        ...(changeset === undefined ? {} : { changeset }),
      })
      checks.push({
        file,
        found,
        verdict: answer.verdict,
        refusals: answer.verdict.errors.filter(isRefusal),
        failure: undefined,
      })
    } catch (error) {
      if (!(error instanceof ToolFailure)) throw error
      checks.push({
        file,
        found: undefined,
        verdict: undefined,
        refusals: [],
        failure: error.message,
      })
    }
  }
  return checks
}

function dryRunReport(checks: readonly Check[]): string {
  const lines: string[] = []
  for (const { file, verdict, refusals, failure } of checks) {
    const state = failure !== undefined || refusals.length > 0 ? 'refused' : 'ok'
    lines.push(`${state.padEnd(7)}  ${printable(file.path)}`)
    for (const violation of verdict?.errors ?? [])
      lines.push(`         ${violationLine(violation)}`)
    for (const violation of verdict?.warnings ?? [])
      lines.push(`         ${violationLine(violation)}`)
  }
  return lines.join('\n')
}

function refusalReport(refused: readonly Check[], total: number, dryRun: boolean): string {
  const lines = refused.flatMap(({ file, refusals, failure }) =>
    failure !== undefined
      ? [`  ${printable(file.path)}: ${failure}`]
      : refusals.map((violation) => `  ${printable(file.path)}: ${violationLine(violation)}`),
  )
  return [
    `${refused.length} of ${count(total, 'file')} would be refused, so ${dryRun ? 'a real import would write nothing' : 'nothing was written'}:`,
    ...lines,
    'Fix them and run the import again.',
  ].join('\n')
}

function violationLine(violation: Violation): string {
  const line = violation.line === undefined ? '' : ` (line ${violation.line})`
  return printable(
    `${violation.severity} [${violation.contract}] ${violation.path}${line}: ${violation.message} Fix: ${violation.fix}`,
  )
}

interface Imported {
  file: ContentFile
  summary: EntrySummary
}

interface Drafts {
  created: number
  updated: number
  unchanged: number
  conflicts: number
  failed: number
  entries: Imported[]
}

interface Target {
  manifest: Manifest | undefined
  changeset: string | undefined
  version: Pinned | undefined
  synced: Map<string, Exported>
}

class Conflict extends ToolFailure {
  override readonly name: string = 'Conflict'
}

async function writeDrafts(
  session: Session,
  files: readonly ContentFile[],
  out: (message: string) => void,
  checks: readonly Check[],
  { manifest, changeset, version, synced }: Target,
): Promise<Drafts> {
  const drafts: Drafts = {
    created: 0,
    updated: 0,
    unchanged: 0,
    conflicts: 0,
    failed: 0,
    entries: [],
  }
  const record = async (
    file: ContentFile,
    written: EntrySummary | undefined,
    markdown: string | undefined,
  ): Promise<void> => {
    if (manifest === undefined) return
    const { entry } = await findEntry(session, file, changeset)
    if (
      !entry ||
      !written ||
      entry.id !== written.id ||
      entry.version !== written.version ||
      entry.markdown !== (markdown ?? file.markdown)
    )
      throw new Conflict('the entry changed before the import could record its revision')
    synced.set(file.path, recordOf(entry, file.markdown))
  }
  const fresh = new Map(checks.map((check) => [check.file, check.verdict]))
  const known = new Map(checks.map((check) => [check.file, check.found]))
  const inside = changeset === undefined ? {} : { changeset }
  for (const file of files) {
    const label = printable(file.path.replace(/\.md$/, ''))
    try {
      const found = known.get(file) ?? (await findEntry(session, file, changeset))
      const exported = manifest?.entries[file.path]
      const current = found.entry
      if (current === undefined) {
        if (exported !== undefined) {
          throw new Conflict('the entry is gone from the site since the export')
        }
        const input = {
          collection: file.collection,
          ...(file.collection === version?.collection ? { contentVersion: version.key } : {}),
          locale: file.locale,
          slug: file.slug,
          markdown: file.markdown,
          ...(file.parent === undefined ? {} : { parent: file.parent }),
          ...inside,
        }
        const created = await session.call(createDraft, {
          ...input,
          idempotencyKey: keyOf(createDraft.name, input),
        })
        if (created.outcome !== 'saved' || created.entry === undefined) {
          throw new ToolFailure(`create_draft ${created.outcome}${refusalReasons(created.verdict)}`)
        }
        await record(file, created.entry, created.markdown)
        drafts.created += 1
        drafts.entries.push({ file, summary: created.entry })
        out(draftLine('created', label, created.entry, created.verdict))
        continue
      }
      if (exported === undefined && manifest !== undefined) {
        throw new Conflict(
          `the site has an entry at this path, ${current.id}, that the export did not have`,
        )
      }
      if (exported !== undefined && current.id !== exported.id)
        throw new Conflict('the exported entry no longer owns this path')
      if (exported !== undefined && sha256(file.markdown) === exported.sha256) {
        drafts.unchanged += 1
        drafts.entries.push({ file, summary: current })
        out(draftLine('unchanged', label, current, fresh.get(file)))
        continue
      }
      const base =
        exported === undefined || current.revision === exported.revision ? current : exported
      if (base === exported && current.version < exported.version)
        throw new Conflict(
          `the site is at version ${current.version}, and the export was of version ${exported.version}`,
        )
      if (base === exported && current.version === exported.version) {
        throw new Conflict(
          `the site is at version ${current.version} with another revision than ${exported.revision}, the one the export or the last import had`,
        )
      }
      const input = { id: base.id, version: base.version, markdown: file.markdown, ...inside }
      const updated = await session.call(updateDraft, {
        ...input,
        idempotencyKey: keyOf(updateDraft.name, input),
      })
      if (updated.outcome === 'conflict') {
        const now = updated.conflict?.currentVersion
        if (exported !== undefined) {
          throw new Conflict(
            `the site is at version ${now ?? 'another'}, and the export was of version ${exported.version}`,
          )
        }
        throw new ToolFailure(
          `update_draft conflict: someone changed the entry while it was imported${now === undefined ? '' : ` (it is at version ${now} now)`}`,
        )
      }
      if (updated.outcome === 'saved' || updated.outcome === 'unchanged') {
        await record(file, updated.entry, updated.markdown)
        const entry = updated.entry ?? current
        const kind = updated.outcome === 'saved' ? 'updated' : 'unchanged'
        drafts[kind] += 1
        drafts.entries.push({ file, summary: entry })
        const verdict =
          kind === 'unchanged' ? (fresh.get(file) ?? updated.verdict) : updated.verdict
        out(draftLine(kind, label, entry, verdict))
        continue
      }
      throw new ToolFailure(`update_draft ${updated.outcome}${refusalReasons(updated.verdict)}`)
    } catch (error) {
      if (error instanceof Conflict) {
        drafts.conflicts += 1
        out(`${'conflict'.padEnd(9)}  ${label}  ${error.message}`)
        continue
      }
      if (!(error instanceof ToolFailure)) throw error
      drafts.failed += 1
      out(`${'failed'.padEnd(9)}  ${label}  ${error.message}`)
    }
  }
  return drafts
}

function refusalReasons(verdict: Verdict | undefined): string {
  const reasons = (verdict?.errors ?? []).map((violation) => violationLine(violation))
  return reasons.length === 0 ? '' : `: ${reasons.join('; ')}`
}

function draftLine(
  kind: 'created' | 'updated' | 'unchanged',
  label: string,
  entry: EntrySummary,
  verdict: Verdict | undefined,
): string {
  const errors = verdict?.errors.length ?? 0
  const warnings = verdict?.warnings.length ?? 0
  const notes = [
    errors > 0 ? count(errors, 'error') : undefined,
    warnings > 0 ? count(warnings, 'warning') : undefined,
  ].filter((note) => note !== undefined)
  return `${kind.padEnd(9)}  ${label}  ${entry.id}  v${entry.version}${notes.length === 0 ? '' : ` (${notes.join(', ')})`}`
}

interface Published {
  published: number
  needsAcknowledgement: number
  blocked: number
  reviews: number
  other: number
}

const GROUP_SIZE = 100

async function publishAll(
  session: Session,
  entries: readonly Imported[],
  out: (message: string) => void,
): Promise<Published> {
  const result: Published = {
    published: 0,
    needsAcknowledgement: 0,
    blocked: 0,
    reviews: 0,
    other: 0,
  }
  const labelOf = ({ file }: Imported) => printable(file.path.replace(/\.md$/, ''))
  const line = (imported: Imported, outcome: string, details: readonly string[] = []): string =>
    [
      `${outcome.padEnd(21)}  ${labelOf(imported)}  ${imported.summary.id}`,
      ...details.map((detail) => `    ${detail}`),
    ].join('\n')
  let alone = false
  for (let start = 0; start < entries.length; start += GROUP_SIZE) {
    let pending = entries.slice(start, start + GROUP_SIZE)
    while (pending.length > 0) {
      const [first, ...rest] = pending
      if (first === undefined) break
      const batch = alone ? [first] : pending
      let answer
      try {
        answer = await session.call(publish, {
          id: first.summary.id,
          version: first.summary.version,
          ...(alone
            ? {}
            : { group: rest.map(({ summary }) => ({ id: summary.id, version: summary.version })) }),
        })
      } catch (error) {
        if (!(error instanceof ToolFailure)) throw error
        if (!alone && batch.length > 1) {
          alone = true
          continue
        }
        for (const imported of batch) out(line(imported, 'failed', [error.message]))
        result.other += batch.length
        pending = pending.filter((imported) => !batch.includes(imported))
        continue
      }
      if (answer.outcome === 'published' || answer.outcome === 'scheduled') {
        for (const imported of batch) out(line(imported, 'published'))
        result.published += batch.length
        pending = pending.filter((imported) => !batch.includes(imported))
        continue
      }
      if (answer.outcome === 'pending_review') {
        for (const imported of batch) out(line(imported, 'pending_review'))
        result.reviews += batch.length
        pending = pending.filter((imported) => !batch.includes(imported))
        continue
      }
      const failed = batch.find(({ summary }) => summary.id === answer.failedEntry) ?? first
      switch (answer.outcome) {
        case 'needs_acknowledgement':
          result.needsAcknowledgement += 1
          out(
            line(
              failed,
              'needs_acknowledgement',
              (answer.verdict?.warnings ?? []).map(violationLine),
            ),
          )
          break
        case 'blocked':
          result.blocked += 1
          out(line(failed, 'blocked', (answer.verdict?.errors ?? []).map(violationLine)))
          break
        case 'conflict':
          result.other += 1
          out(line(failed, 'conflict', ['someone changed the entry after it was imported']))
          break
        case 'not_found':
          result.other += 1
          out(line(failed, 'not_found', ['the entry is gone']))
          break
      }
      pending = pending.filter((imported) => imported !== failed)
    }
  }
  return result
}

function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`
}

function collectionSummary(files: readonly ContentFile[]): string {
  const sizes = new Map<string, number>()
  for (const file of files) sizes.set(file.collection, (sizes.get(file.collection) ?? 0) + 1)
  return [...sizes].map(([collection, size]) => `${printable(collection)}: ${size}`).join(', ')
}

function listSome(paths: readonly string[]): string {
  const shown = paths.slice(0, 5).map(printable)
  return paths.length > shown.length
    ? `${shown.join(', ')} and ${paths.length - shown.length} more`
    : shown.join(', ')
}

export function withAssetIds<File extends ContentFile>(
  files: readonly File[],
  moved: ReadonlyMap<string, string>,
): File[] {
  if (moved.size === 0) return [...files]
  return files.map((file) => ({
    ...file,
    markdown: file.markdown.replace(
      /asset:(ast_[0-9a-f]{26})(?![0-9a-f])/g,
      (whole, id: string) => {
        const now = moved.get(id)
        return now === undefined ? whole : `asset:${now}`
      },
    ),
  }))
}

function pendingOf(found: LocalImages): Images | undefined {
  const byKey = new Map([...found.byPath.values()].map((image) => [image.key, image]))
  if (byKey.size === 0) return undefined
  return {
    from: 'that the pages show',
    list: [...byKey.values()]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((image) => ({
        name: image.filename,
        key: image.key,
        filename: image.filename,
        alt: image.alt,
        data: () => readFileSync(image.path),
      })),
  }
}

export function isAlts(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((alt) => typeof alt === 'string')
  )
}

function manifestImages(root: string, directory: string): Images | undefined {
  const manifestFile = join(root, '_assets', 'assets.json')
  if (!existsSync(manifestFile)) return undefined
  let manifest: Record<string, { alt?: unknown; alts?: unknown; filename?: unknown }>
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  } catch {
    throw new CliError(`${directory}/_assets/assets.json is not JSON. Nothing was sent.`)
  }
  const list = Object.keys(manifest)
    .sort()
    .map((name): PendingImage => {
      const { alt, alts, filename } = manifest[name] ?? {}
      if (
        !/^ast_[0-9a-f]{26}\./.test(name) ||
        !Object.values(EXTENSIONS).includes(name.slice(31)) ||
        typeof alt !== 'string' ||
        !(alts === undefined || isAlts(alts))
      ) {
        throw new CliError(
          `${directory}/_assets/assets.json names ${printable(name)} without its alt, or not as an export writes it. Nothing more was sent.`,
        )
      }
      return {
        name,
        key: name.slice(0, name.indexOf('.')),
        filename: typeof filename === 'string' && filename !== '' ? filename : name,
        alt,
        ...(alts === undefined ? {} : { alts }),
        data: () => readFileSync(join(root, '_assets', name)),
      }
    })
  return { from: `of ${directory}/_assets`, list }
}

export async function uploadImages(
  session: Session,
  images: Images | undefined,
  changeset: string | undefined,
  out: (message: string) => void,
): Promise<Map<string, string>> {
  const moved = new Map<string, string>()
  if (images === undefined) return moved
  let created = 0
  let existing = 0
  for (const image of images.list) {
    const { filename, alt } = image
    const data = image.data()
    if (image.planned && image.planned.digest !== sha256(data))
      throw new CliError(
        `The file ${printable(image.name)} changed after validation. Run the import again.`,
      )
    const answer =
      data.length > 3 * 1024 * 1024 - 8192
        ? await session.putAsset(filename, alt, data)
        : await session.call(uploadAsset, { filename, alt, data: data.toString('base64') })
    if (answer.outcome === 'created') created += 1
    else if (answer.outcome === 'exists') existing += 1
    else {
      throw new CliError(
        `could not upload ${printable(image.name)}: ${answer.problem?.message ?? answer.outcome} ${answer.problem?.fix ?? ''}`.trim(),
      )
    }
    if (answer.asset === undefined) {
      throw new CliError(`could not upload ${printable(image.name)}: Hollware answered no asset.`)
    }
    if (image.planned && image.planned.id !== answer.asset.id)
      throw new CliError(
        `The uploaded file ${printable(image.name)} differs from the one validated. Check the file and run the import again.`,
      )
    if (answer.asset.id !== image.key) moved.set(image.key, answer.asset.id)
    for (const [locale, alt] of Object.entries(image.alts ?? {})) {
      if (answer.asset.alts?.[locale] === alt) continue
      if (changeset)
        out(
          `Skipped ${printable(locale)} alt text for ${answer.asset.id}. Asset translations are live outside the ChangeSet.`,
        )
      else await session.call(updateAsset, { id: answer.asset.id, alt, locale })
    }
  }
  out(`Images: ${created} uploaded, ${existing} already there.`)
  return moved
}

function withoutTrailingSlashes(text: string): string {
  let end = text.length
  while (end > 0 && text[end - 1] === '/') end--
  return text.slice(0, end)
}
