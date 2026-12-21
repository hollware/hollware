import type { schemas } from '@hollware/core'
import * as z from 'zod'
import { CliError } from './errors.ts'
import { printable } from './format.ts'
import type { Session } from './import/session.ts'

type Described = z.output<typeof schemas.collectionDescription>

export interface Pinned {
  readonly collection: string
  readonly key: string
}

export function pinVersion(
  collections: readonly Described[],
  asked: string | undefined,
  command: 'import' | 'export' | 'promote',
): Pinned | undefined {
  const versioned = collections.filter((one) => one.contentVersions !== undefined)
  const [first] = versioned
  if (asked === undefined) {
    if (first === undefined) return undefined
    throw new CliError(
      `${versioned.map((one) => `the collection ${printable(one.name)} has versions, ${versionsOf(one)}`).join('; ')}: name one with --content-version <key>, and ${command === 'import' ? 'use a directory with that collection alone' : 'its collection alone with --collection'}. Nothing was written.`,
    )
  }
  if (first?.contentVersions === undefined) {
    throw new CliError(
      `--content-version is for a collection with versions, and ${collections.map((one) => printable(one.name)).join(', ')} has none: leave it out. Nothing was written.`,
    )
  }
  if (collections.length > 1) {
    throw new CliError(
      `--content-version names a version of one collection: ${command === 'import' ? 'use a directory containing only' : 'give that one alone, --collection'} ${printable(first.name)}. Nothing was written.`,
    )
  }
  const { versions, aliases } = first.contentVersions
  if (versions.some((version) => version.key === asked)) {
    return { collection: first.name, key: asked }
  }
  const target = aliases[asked]
  if (target !== undefined && command === 'export') return { collection: first.name, key: target }
  if (target !== undefined) {
    throw new CliError(
      `${printable(JSON.stringify(asked))} is an alias of the version ${printable(target)}, and a write goes to a version, never through an alias: --content-version ${printable(target)}. Nothing was written.`,
    )
  }
  throw new CliError(
    `the collection ${printable(first.name)} has no version ${printable(JSON.stringify(asked))}: it has ${versionsOf(first)}. Nothing was written.`,
  )
}

function versionsOf(collection: Described): string {
  const { versions = [], aliases = {} } = collection.contentVersions ?? {}
  return versions
    .map((version) => {
      const named = Object.keys(aliases).filter((alias) => aliases[alias] === version.key)
      return printable(named.length === 0 ? version.key : `${version.key} (${named.join(', ')})`)
    })
    .join(', ')
}

export function pinned(session: Session, version: Pinned | undefined): Session {
  if (version === undefined) return session
  return {
    ...session,
    call: (spec, input) => {
      const given: unknown = input
      const named =
        typeof given === 'object' &&
        given !== null &&
        'collection' in given &&
        given.collection === version.collection &&
        spec.input instanceof z.ZodObject &&
        'contentVersion' in spec.input.shape
      return session.call(
        spec,
        named ? Object.assign({}, input, { contentVersion: version.key }) : input,
      )
    },
  }
}
