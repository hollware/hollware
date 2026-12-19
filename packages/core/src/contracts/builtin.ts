import { COMPONENTS } from './components.ts'
import { type ContractDescription, describeContract } from './description.ts'
import { DISALLOWED_ATTRIBUTE, RAW_HTML, UNKNOWN_COMPONENT, UNSAFE_URL } from './safety.ts'
import type { Contract } from './types.ts'

/**
 * Every id Hollware's own contracts use. The config module reserves them: a contract of a site
 * cannot take one, except through `contracts.*`, which makes the opt-in ones.
 *
 * - Always on, run by `runContracts`: `schema`, `components` and the four content-safety
 *   contracts, `raw-html`, `unknown-component`, `disallowed-attribute` and `unsafe-url`.
 * - Opt-in, listed in a collection's `contracts`: `translation-pair`, `internal-links-resolve`
 *   and `images-have-alt`.
 * - Always on, found before the contracts run: `size-limit` (made by the pipeline for
 *   `maxMarkdownBytes` and by the store for the row, with `sizeLimitViolation`),
 *   `frontmatter-syntax` and `comark-parse` (made by the pipeline), and `unique-slug` and
 *   `unique-translation` (made when the store finds the slug or the translation group taken), and
 *   `entry-parent` (made when a nested entry cannot go under the parent it names). `unique-slug` is
 *   also in the verdict of an entry whose path another route of the site answers. A
 *   write with one of them is `refused`, so no verdict is made for it: they are
 *   `REFUSAL_CONTRACT_IDS`.
 * - Always on, found by the server after the contracts run, as it knows the site's assets and recipes:
 *   `asset-exists` and `layout-exists`.
 */
export const BUILT_IN_CONTRACT_IDS = [
  'schema',
  'components',
  'raw-html',
  'unknown-component',
  'disallowed-attribute',
  'unsafe-url',
  'asset-exists',
  'layout-exists',
  'translation-pair',
  'internal-links-resolve',
  'images-have-alt',
  'size-limit',
  'frontmatter-syntax',
  'comark-parse',
  'unique-slug',
  'unique-translation',
  'entry-parent',
] as const

export type BuiltInContractId = (typeof BUILT_IN_CONTRACT_IDS)[number]

/**
 * The ids of the violations that make a write `refused` instead of saving it: a file that cannot
 * be stored, because it is over a size limit, its frontmatter is not YAML or its Markdown does not
 * parse, or whose slug or translation group another entry holds. Every other violation is saved
 * with the draft and only blocks publishing. Plain strings, so that a violation's `contract` can be
 * looked up in the list.
 */
export const REFUSAL_CONTRACT_IDS: readonly string[] = [
  'size-limit',
  'frontmatter-syntax',
  'comark-parse',
  'unique-slug',
  'unique-translation',
  'entry-parent',
]

/** Whether a violation keeps the file from being stored at all, not only from being published. */
export function isRefusal(violation: {
  readonly contract: string
  readonly code?: string | undefined
  readonly params?: Readonly<Record<string, unknown>> | undefined
}): boolean {
  if (violation.code === 'unique-slug.route') return false
  if (violation.code === 'unique-translation.publication') return false
  const reason = violation.params?.['reason']
  if (reason === 'unpublished' || reason === 'has_children') return false
  return REFUSAL_CONTRACT_IDS.includes(violation.contract)
}

export const SCHEMA_CONTRACT: Omit<Contract<unknown>, 'check'> = {
  id: 'schema',
  severity: 'error',
  description:
    'The frontmatter matches the schema of the collection, which describe_site shows as JSON Schema.',
}

export const ALWAYS_ON_CONTRACTS: readonly Contract<unknown>[] = [
  COMPONENTS,
  RAW_HTML,
  UNKNOWN_COMPONENT,
  DISALLOWED_ATTRIBUTE,
  UNSAFE_URL,
]

const SERVER_CONTRACTS: readonly Omit<Contract<unknown>, 'check'>[] = [
  {
    id: 'asset-exists',
    severity: 'error',
    description:
      'Every asset:ast_… reference of the frontmatter and the body names an asset of the site, as upload_asset answered it.',
  },
  {
    id: 'layout-exists',
    severity: 'error',
    description:
      'The recipe the layout of the entry names is a recipe of the site, or of the ChangeSet it is written in, and binds only fields of its collection.',
  },
]

const PIPELINE_CONTRACTS: readonly Omit<Contract<unknown>, 'check'>[] = [
  {
    id: 'size-limit',
    severity: 'error',
    description: 'The whole Markdown file stays within the size limit of the collection.',
  },
  {
    id: 'frontmatter-syntax',
    severity: 'error',
    description: 'The frontmatter is valid YAML between two --- lines at the top of the file.',
  },
  {
    id: 'comark-parse',
    severity: 'error',
    description: 'The Markdown parses.',
  },
  {
    id: 'unique-slug',
    severity: 'error',
    description: 'No other entry of the collection and locale has the slug.',
  },
  {
    id: 'unique-translation',
    severity: 'error',
    description: 'No other entry of the collection and locale belongs to the translation group.',
  },
  {
    id: 'entry-parent',
    severity: 'error',
    description:
      'In a nested collection, the parent exists in the collection and locale, and the entry is no deeper than nesting.maxDepth.',
  },
]

/**
 * The always-on contracts as `describe_site` shows them, in `BUILT_IN_CONTRACT_IDS` order. The
 * opt-in ones are not here: a collection that uses one lists it in its own `contracts`.
 */
export function describeBuiltInContracts(): ContractDescription[] {
  return [SCHEMA_CONTRACT, ...ALWAYS_ON_CONTRACTS, ...SERVER_CONTRACTS, ...PIPELINE_CONTRACTS].map(
    (contract) => describeContract(contract),
  )
}
