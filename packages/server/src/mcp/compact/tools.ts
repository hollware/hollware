import { HollwareError, type OperationName, type Scope } from '@hollware/core'
import type { ToolAnnotations } from '@modelcontextprotocol/server'
import type * as z from 'zod'
import { childKey, claimManifest } from '../../ops/batches.ts'
import type { OperationContext } from '../../ops/types.ts'
import { annotationsOf, EFFECT_ANNOTATIONS } from '../annotations.ts'
import {
  applyInput,
  applyOutput,
  checkInput,
  checkOutput,
  commitInput,
  commitOutput,
  getInput,
  getOutput,
  openInput,
  openOutput,
  operation,
  PATCH_KINDS,
  PATCHES,
  patchScopes,
  READS,
  readInput,
  readOutput,
  type PatchKind,
  type ReadKind,
} from './specs.ts'

export interface Runtime {
  readonly context: OperationContext
  readonly expired: () => boolean
  readonly cross: (
    name: OperationName,
    input: unknown,
    options?: { readonly bounded?: boolean; readonly parent?: string },
  ) => Promise<Record<string, unknown>>
}

export interface CompactAnswer {
  readonly output: Record<string, unknown>
  readonly isError: boolean
}

export interface CompactTool {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly input: z.ZodType
  readonly output: z.ZodType
  readonly annotations: ToolAnnotations
  readonly operations: readonly OperationName[]
  readonly alternatives: readonly (readonly Scope[])[]
  readonly run: (input: unknown, runtime: Runtime) => Promise<CompactAnswer>
}

export const ABANDONED_AFTER_MS = 60_000

const MAX_CHECK_PAGES = 10

const CHECK_PAGE = 100

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isErrorOf = (name: OperationName, outcome: unknown): boolean =>
  Reflect.get(operation(name).outcomes, String(outcome))?.isError === true

const problemOf = (error: HollwareError) => ({
  code: error.code,
  message: error.message,
  fix: error.fix,
})

function changeOf(output: Json): Json | undefined {
  const changeset = output['changeset']
  if (!isRecord(changeset)) return undefined
  return {
    id: changeset['id'],
    status: changeset['status'],
    generation: changeset['generation'],
  }
}

function verdictOf(value: unknown) {
  if (!isRecord(value)) return undefined
  const listed = (key: 'errors' | 'warnings') => {
    const list = value[key]
    return Array.isArray(list) ? list.filter(isRecord) : []
  }
  const errors = listed('errors')
  const warnings = listed('warnings')
  return {
    errors: errors.length,
    warnings: warnings.length,
    first: [...errors, ...warnings].slice(0, 5).map((violation) => ({
      severity: violation['severity'] === 'warning' ? 'warning' : 'error',
      contract: String(violation['contract']),
      path: String(violation['path']),
      ...(typeof violation['line'] === 'number' ? { line: violation['line'] } : {}),
      message: String(violation['message']),
      fix: String(violation['fix']),
    })),
  }
}

function entryOf(value: unknown) {
  if (!isRecord(value)) return undefined
  return {
    id: String(value['id']),
    collection: String(value['collection']),
    locale: String(value['locale']),
    slug: String(value['slug']),
    version: Number(value['version']),
  }
}

function inputOf(kind: PatchKind, patch: Json, change: string, key: string): Json {
  const { kind: _kind, ...fields } = patch
  const { handle } = PATCHES[kind]
  return { ...fields, [handle]: change, idempotencyKey: key }
}

function resultOf(index: number, kind: PatchKind, change: string, output: Json): Json {
  const name = PATCHES[kind].operation
  const changeset = output['changeset']
  if (isRecord(changeset) && changeset['id'] !== change) {
    throw new Error(`${name} answered for the ChangeSet ${String(changeset['id'])}, not ${change}`)
  }
  const verdict = verdictOf(output['verdict'])
  const entry = entryOf(output['entry'])
  const conflicts = output['conflicts']
  return {
    index,
    kind,
    outcome: String(output['outcome']),
    isError: isErrorOf(name, output['outcome']),
    ...(isRecord(output['receipt']) ? { receipt: output['receipt'] } : {}),
    ...(entry === undefined ? {} : { entry }),
    ...(verdict === undefined ? {} : { verdict }),
    ...(Array.isArray(conflicts) ? { conflicts: conflicts.length } : {}),
  }
}

async function apply(raw: unknown, runtime: Runtime): Promise<CompactAnswer> {
  const input = applyInput.parse(raw)
  const { change, patches, stopOnError } = input
  const opened = await runtime.cross('get_changeset', { id: change, limit: 1 }, { bounded: true })
  const before = changeOf(opened)
  if (opened['outcome'] !== 'ok' || before === undefined) {
    return { output: { outcome: 'not_found', results: [] }, isError: true }
  }
  const manifest = await claimManifest(
    runtime.context,
    'apply_change',
    input.idempotencyKey,
    { change, patches, stopOnError },
    { change, patches: patches.length, stopOnError, generation: before['generation'] },
  )
  const site = runtime.context.site.key
  const results: Json[] = []
  let stopped: 'stop' | 'time' | 'in_flight' | null = null
  for (const [index, patch] of patches.entries()) {
    const kind = patch['kind'] as PatchKind
    if (stopped === null && runtime.expired()) stopped = 'time'
    if (stopped !== null) {
      results.push({ index, kind, outcome: 'skipped', isError: false, reason: stopped })
      continue
    }
    const key = childKey(manifest, index)
    const held = await runtime.context.store.findOperation(site, { key })
    if (held?.state === 'running') {
      const age = runtime.context.clock.now().getTime() - Date.parse(held.updatedAt)
      const abandoned = age >= ABANDONED_AFTER_MS
      results.push({
        index,
        kind,
        outcome: abandoned ? 'committed' : 'in_flight',
        isError: !abandoned,
        receipt: { id: held.id, key, replayed: true },
      })
      if (!abandoned) stopped = 'in_flight'
      continue
    }
    try {
      const output = await runtime.cross(
        PATCHES[kind].operation,
        inputOf(kind, patch, change, key),
        { parent: manifest.id },
      )
      const result = resultOf(index, kind, change, output)
      results.push(result)
      if (result['isError'] === true && stopOnError) stopped = 'stop'
    } catch (error) {
      if (!(error instanceof HollwareError)) throw error
      results.push({ index, kind, outcome: 'error', isError: true, error: problemOf(error) })
      if (stopOnError) stopped = 'stop'
    }
  }
  const after = changeOf(
    await runtime.cross('get_changeset', { id: change, limit: 1 }, { bounded: true }),
  )
  const done = results.filter(
    (result) => result['isError'] !== true && result['outcome'] !== 'skipped',
  ).length
  const outcome = done === results.length ? 'applied' : done === 0 ? 'refused' : 'partial'
  return {
    output: {
      outcome,
      change: after ?? before,
      receipt: { id: manifest.id, key: manifest.key, replayed: manifest.resumed },
      results,
    },
    isError: outcome !== 'applied',
  }
}

async function readSite(raw: unknown, runtime: Runtime): Promise<CompactAnswer> {
  const { reads } = readInput.parse(raw)
  const results: Json[] = []
  for (const read of reads) {
    const { kind, ...fields } = read as Json & { kind: ReadKind }
    const name = READS[kind]
    try {
      const result = await runtime.cross(name, fields, { bounded: true })
      results.push({
        kind,
        outcome: String(result['outcome']),
        isError: isErrorOf(name, result['outcome']),
        result,
      })
    } catch (error) {
      if (!(error instanceof HollwareError)) throw error
      results.push({ kind, outcome: 'error', isError: true, error: problemOf(error) })
    }
  }
  const failed = results.filter((result) => result['isError'] === true).length
  const outcome = failed === 0 ? 'ok' : failed === results.length ? 'failed' : 'partial'
  return { output: { outcome, results }, isError: outcome === 'failed' }
}

async function open(raw: unknown, runtime: Runtime): Promise<CompactAnswer> {
  const output = await runtime.cross('create_changeset', raw, { bounded: true })
  return {
    output: {
      outcome: output['outcome'],
      change: changeOf(output),
      ...(isRecord(output['receipt']) ? { receipt: output['receipt'] } : {}),
    },
    isError: false,
  }
}

async function getChange(raw: unknown, runtime: Runtime): Promise<CompactAnswer> {
  const { change, ...fields } = getInput.parse(raw)
  const result = await runtime.cross('get_changeset', { ...fields, id: change }, { bounded: true })
  return {
    output: { outcome: String(result['outcome']), result },
    isError: isErrorOf('get_changeset', result['outcome']),
  }
}

type Finding = Json

function findingsOfItem(item: Json, blocking: Finding[], warnings: Finding[]): void {
  const entry = isRecord(item['entry']) ? String(item['entry']['id']) : undefined
  const checks = isRecord(item['checks']) ? item['checks'] : null
  const errors = Number(checks?.['errors'] ?? 0)
  const warned = Number(checks?.['warnings'] ?? 0)
  if (errors > 0) blocking.push({ kind: 'errors', entry, count: errors })
  if (item['stale'] === true) blocking.push({ kind: 'stale', entry })
  if (isRecord(item['port'])) blocking.push({ kind: 'port', entry })
  if (warned > 0) warnings.push({ kind: 'warnings', entry, count: warned })
  const translations = Array.isArray(item['translations']) ? item['translations'] : []
  const behind = translations.filter(
    (translation) => isRecord(translation) && translation['outdated'] === true,
  ).length
  if (behind > 0) warnings.push({ kind: 'translation_behind', entry, count: behind })
}

function findingsOfDefinitions(first: Json, blocking: Finding[]): void {
  for (const key of ['menus', 'recipes', 'layouts', 'blocks']) {
    const list = first[key]
    if (!Array.isArray(list)) continue
    for (const definition of list) {
      if (isRecord(definition) && definition['stale'] === true) {
        blocking.push({ kind: 'definition_stale', name: String(definition['name']) })
      }
    }
  }
}

function findingsOfReferrers(first: Json, blocking: Finding[], warnings: Finding[]): void {
  const referrers = Array.isArray(first['referrers']) ? first['referrers'] : []
  for (const referrer of referrers) {
    if (!isRecord(referrer)) continue
    const verdict = verdictOf(referrer['verdict'])
    const entry = isRecord(referrer['entry']) ? String(referrer['entry']['id']) : undefined
    if (verdict !== undefined && verdict.errors > 0) {
      blocking.push({ kind: 'broken_link', entry, count: verdict.errors })
    } else if (verdict !== undefined && verdict.warnings > 0) {
      warnings.push({ kind: 'broken_link', entry, count: verdict.warnings })
    }
  }
}

async function check(raw: unknown, runtime: Runtime): Promise<CompactAnswer> {
  const { change } = checkInput.parse(raw)
  const items: Json[] = []
  let first: Json | null = null
  let cursor: string | null = null
  let complete = true
  for (let page = 0; ; page += 1) {
    if (page === MAX_CHECK_PAGES) {
      complete = false
      break
    }
    const answer = await runtime.cross(
      'get_changeset',
      { id: change, limit: CHECK_PAGE, ...(cursor === null ? {} : { cursor }) },
      { bounded: true },
    )
    if (answer['outcome'] === 'not_found') {
      return { output: { outcome: 'not_found' }, isError: true }
    }
    if (answer['outcome'] !== 'ok') {
      complete = false
      break
    }
    first ??= answer
    if (Array.isArray(answer['items'])) items.push(...answer['items'].filter(isRecord))
    const next = answer['nextCursor']
    if (typeof next !== 'string') break
    cursor = next
  }
  const blocking: Finding[] = []
  const warnings: Finding[] = []
  const changeset = first === null ? undefined : changeOf(first)
  if (changeset !== undefined && changeset['status'] !== 'open') {
    blocking.push({ kind: 'not_open' })
  }
  if (first !== null) {
    findingsOfReferrers(first, blocking, warnings)
    findingsOfDefinitions(first, blocking)
  }
  for (const item of items) findingsOfItem(item, blocking, warnings)
  if (!complete) blocking.push({ kind: 'incomplete' })
  return {
    output: {
      outcome: 'ok',
      ...(changeset === undefined ? {} : { change: changeset }),
      complete,
      ready: complete && blocking.length === 0,
      blocking,
      warnings,
      entries: items.length,
    },
    isError: false,
  }
}

async function commit(raw: unknown, runtime: Runtime): Promise<CompactAnswer> {
  const { change, acknowledgeWarnings, idempotencyKey } = commitInput.parse(raw)
  const output = await runtime.cross(
    'request_review',
    {
      changeset: change,
      acknowledgeWarnings,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    },
    { bounded: true },
  )
  const review = isRecord(output['changesetReview']) ? output['changesetReview']['id'] : undefined
  const verdict = verdictOf(output['verdict'])
  return {
    output: {
      outcome: String(output['outcome']),
      isError: isErrorOf('request_review', output['outcome']),
      ...(typeof review === 'string' ? { review } : {}),
      ...(typeof output['failedEntry'] === 'string' ? { failedEntry: output['failedEntry'] } : {}),
      ...(verdict === undefined ? {} : { verdict }),
      ...(isRecord(output['receipt']) ? { receipt: output['receipt'] } : {}),
    },
    isError: isErrorOf('request_review', output['outcome']),
  }
}

function same(name: OperationName, retold: Readonly<Record<string, string>> = {}): CompactTool {
  const spec = operation(name)
  let description = spec.description
  for (const [said, instead] of Object.entries(retold))
    description = description.replace(said, instead)
  return {
    name,
    title: spec.title,
    description,
    input: spec.input,
    output: spec.output,
    annotations: annotationsOf(name, spec.effect),
    operations: [name],
    alternatives: [spec.scopes],
    run: async (input, runtime) => {
      const output = await runtime.cross(name, input, { bounded: true })
      return { output, isError: isErrorOf(name, output['outcome']) }
    },
  }
}

const READ_ONLY = EFFECT_ANNOTATIONS.read

export const COMPACT_TOOLS: readonly CompactTool[] = [
  {
    name: 'apply_change',
    title: 'Apply changes to a ChangeSet',
    description:
      'Writes up to 25 patches in one ChangeSet, in order: create, draft, section, insert_section, move_section, delete_section, fields, move, menu, rebase, resolve and port, each with the input of its operation but the ChangeSet, which change names. Each patch is checked with the scopes, grant and contracts of its operation, and answers its outcome, its receipt, the entry and how many errors and warnings its contracts find. A retry with the same idempotencyKey and patches runs only those that did not go through. Nothing reaches the site until a person puts the ChangeSet live.',
    input: applyInput,
    output: applyOutput,
    annotations: { ...EFFECT_ANNOTATIONS.edit, idempotentHint: true },
    operations: ['get_changeset', ...PATCH_KINDS.map((kind) => PATCHES[kind].operation)],
    alternatives: PATCH_KINDS.map(patchScopes),
    run: apply,
  },
  {
    name: 'check_change',
    title: 'Check a ChangeSet',
    description:
      'Reads the whole ChangeSet and answers whether it is ready to hand to a person: what blocks it (errors, stale entries, ports to settle, broken links, menus or recipes changed live since) and what only warns. complete is false when it could not be read whole, and then it is never ready.',
    input: checkInput,
    output: checkOutput,
    annotations: READ_ONLY,
    operations: ['get_changeset'],
    alternatives: [operation('get_changeset').scopes],
    run: check,
  },
  {
    name: 'commit_change',
    title: 'Hand a ChangeSet to a person',
    description:
      'Asks a person to review the ChangeSet (request_review with changeset): it never puts anything live. needs_acknowledgement lists warnings: commit again with them in acknowledgeWarnings.',
    input: commitInput,
    output: commitOutput,
    annotations: EFFECT_ANNOTATIONS.write,
    operations: ['request_review'],
    alternatives: [operation('request_review').scopes],
    run: commit,
  },
  same('describe_site'),
  {
    name: 'get_change',
    title: 'Read a ChangeSet',
    description:
      'Reads a ChangeSet and answers the result get_changeset gives on /mcp: a page of its entries, or one entry whole with item, its diff and its verdict, or one block type, recipe or layout whole with definition.',
    input: getInput,
    output: getOutput,
    annotations: READ_ONLY,
    operations: ['get_changeset'],
    alternatives: [operation('get_changeset').scopes],
    run: getChange,
  },
  {
    name: 'open_change',
    title: 'Open a ChangeSet',
    description:
      'Opens a ChangeSet, with a title that says what it is for. Write in it with apply_change.',
    input: openInput,
    output: openOutput,
    annotations: EFFECT_ANNOTATIONS.write,
    operations: ['create_changeset'],
    alternatives: [operation('create_changeset').scopes],
    run: open,
  },
  {
    name: 'read_site',
    title: 'Read the site',
    description:
      'Runs up to 10 reads, each a kind and the input of its operation: entry (get_entry), entries (list_entries), translations, translation_diff, menu, assets, asset, asset_usages, redirects, revisions, changes (list_changesets), releases and operation. Each answers its outcome and its result.',
    input: readInput,
    output: readOutput,
    annotations: READ_ONLY,
    operations: Object.values(READS),
    alternatives: [operation('get_entry').scopes],
    run: readSite,
  },
  same('search', { 'read them with list_entries': 'read them with read_site, kind entries' }),
  same('upload_asset', {
    'A larger file goes up with request_upload, which answers a URL to PUT each part to, and complete_upload; from a computer with a personal token,':
      'A larger file goes up from a computer with a personal token:',
  }),
]
