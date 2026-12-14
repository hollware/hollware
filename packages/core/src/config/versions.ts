import * as z from 'zod'
import type { Problems } from './config-error.ts'
import type { ResolvedEdition, ResolvedFamily } from './types.ts'
import { keyPath, quote } from './values.ts'

export interface Editions {
  readonly families: ReadonlyMap<string, ResolvedFamily>
  readonly byName: ReadonlyMap<string, ResolvedEdition>
}

export const CONTENT_VERSION = ':contentVersion'

const KEY = /^[a-z0-9][a-z0-9.-]{0,31}$/
const INTERNAL = /^(.+)@([1-9][0-9]*)$/

const SHAPE_FIX = 'Change versions with the operations that manage them.'
const NO_KEY = 'which no version of the family has'

const key = z.string().regex(KEY)

export const contentVersionsData = z.record(
  z.string(),
  z.strictObject({
    urlStrategy: z.enum(['clean', 'prefixed']).default('clean'),
    next: z.number().int().min(2),
    aliases: z.record(key, z.string()),
    versions: z.record(
      z.string(),
      z.strictObject({
        key,
        label: z.record(z.string(), z.string()).default({}),
        order: z.number().int(),
        copiedFrom: z.string().nullable().default(null),
        maintenance: z
          .enum(['prerelease', 'supported', 'deprecated', 'archived'])
          .default('supported'),
        visibility: z.enum(['public', 'unlisted', 'private']).default('public'),
        indexing: z.enum(['index', 'noindex']).nullable().default(null),
        state: z.enum(['preparing', 'ready', 'deleted']).default('ready'),
        redirectTo: z.string().min(1).optional(),
      }),
    ),
  }),
)

type FamilyData = z.output<typeof contentVersionsData>[string]

interface Declared {
  readonly name: string
  readonly path: string
  readonly edition: FamilyData['versions'][string]
}

function readAliases(
  path: string,
  raw: Readonly<Record<string, string>>,
  byKey: ReadonlyMap<string, Declared>,
  problems: Problems,
): Map<string, Declared> {
  const aliases = new Map<string, Declared>()
  const keys = [...byKey.keys()].map(quote).join(', ')
  for (const [alias, key] of Object.entries(raw)) {
    const at = keyPath(path, alias)
    const target = byKey.get(key)
    if (byKey.has(alias)) {
      problems.add(
        at,
        `${quote(alias)} is also the key of a version`,
        'Rename the alias or the key.',
      )
    } else if (target === undefined) {
      problems.add(at, `points to ${quote(key)}, ${NO_KEY}`, `Point it to one of ${keys}.`)
    } else if (target.edition.state === 'deleted') {
      problems.add(
        at,
        `points to ${quote(target.edition.key)}, a deleted version`,
        'Point it to a version that is not deleted.',
      )
    } else {
      aliases.set(alias, target)
    }
  }
  const stable = aliases.get('stable')
  if (!Object.hasOwn(raw, 'stable')) {
    problems.add(
      path,
      'has no "stable"',
      'Add stable, the key of the default version, such as { stable: "1.x" }.',
    )
  } else if (stable !== undefined && stable.edition.state !== 'ready') {
    problems.add(
      keyPath(path, 'stable'),
      `points to ${quote(stable.edition.key)}, which is not ready`,
      'Point stable to a ready version.',
    )
  }
  return aliases
}

function readFamily(
  path: string,
  family: string,
  data: FamilyData,
  byName: Map<string, ResolvedEdition>,
  problems: Problems,
): ResolvedFamily {
  const versionsPath = keyPath(path, 'versions')
  if (!Object.hasOwn(data.versions, family)) {
    problems.add(
      versionsPath,
      `has no version ${quote(family)}`,
      `Keep ${quote(family)} among the versions.`,
    )
  }
  const all: Declared[] = []
  const byKey = new Map<string, Declared>()
  for (const [name, edition] of Object.entries(data.versions)) {
    const at = keyPath(versionsPath, name)
    const internal = INTERNAL.exec(name)
    const number = Number(internal?.[2])
    if (name !== family && (internal?.[1] !== family || number < 2 || number >= data.next)) {
      problems.add(
        at,
        `${quote(name)} is not a collection of the family ${quote(family)}`,
        `Name it ${quote(family)} or ${quote(`${family}@<n>`)}, n from 2 to below next.`,
      )
      continue
    }
    const declared = { name, path: at, edition }
    all.push(declared)
    const first = byKey.get(edition.key)
    if (first === undefined) {
      byKey.set(edition.key, declared)
    } else {
      problems.add(
        keyPath(at, 'key'),
        `${quote(edition.key)} is already the key of the version at ${first.path}`,
        'Give each version its own key.',
      )
    }
  }
  for (const declared of byKey.values()) {
    const from = declared.edition.copiedFrom
    if (from !== null && !byKey.has(from)) {
      problems.add(
        keyPath(declared.path, 'copiedFrom'),
        `is ${quote(from)}, ${NO_KEY}`,
        'Set it to a key of the family, or null.',
      )
    }
  }
  const aliases = readAliases(keyPath(path, 'aliases'), data.aliases, byKey, problems)
  const stable = aliases.get('stable')
  const ordered = all.sort((a, b) => a.edition.order - b.edition.order)
  for (const { name, edition } of ordered) {
    const isDefault = stable?.name === name
    byName.set(name, {
      ...edition,
      family,
      indexing:
        edition.indexing ??
        (isDefault || edition.maintenance === 'supported' ? 'index' : 'noindex'),
      default: isDefault,
    })
  }
  return {
    urlStrategy: data.urlStrategy,
    next: data.next,
    versions: ordered.map(({ name }) => name),
    aliases: new Map([...aliases].map(([alias, declared]) => [alias, declared.name])),
  }
}

export function readContentVersions(path: string, raw: unknown, problems: Problems): Editions {
  const families = new Map<string, ResolvedFamily>()
  const byName = new Map<string, ResolvedEdition>()
  const parsed = contentVersionsData.safeParse(raw ?? {})
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.add(
        issue.path.reduce<string>((at, part) => keyPath(at, String(part)), path),
        issue.message,
        SHAPE_FIX,
      )
    }
    return { families, byName }
  }
  for (const [family, data] of Object.entries(parsed.data)) {
    families.set(family, readFamily(keyPath(path, family), family, data, byName, problems))
  }
  return { families, byName }
}
