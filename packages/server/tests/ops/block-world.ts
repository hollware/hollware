import { OPERATIONS, type OperationByName, type OperationName } from '@hollware/core'
import type * as z from 'zod'

import { cross } from '../../src/boundary.ts'
import { allHandlers } from '../../src/ops/index.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { setUp } from './definition-world.ts'

const handlers = allHandlers()

export const BLOCK_ID = /^blk_[0-9a-f]{16}$/

export const PAGES = {
  locales: ['en'],
  defaultLocale: 'en',
  collections: {
    pages: {
      schema: { type: 'object', properties: { title: { type: 'string' } } },
      routes: { en: '/:slug/' },
    },
  },
}

export const PRICING = {
  props: {
    type: 'object',
    properties: { plan: { type: 'string' }, cost: { type: 'number' } },
    required: ['plan'],
    additionalProperties: false,
  },
  slots: { default: { blocks: ['feature'], markdown: true } },
  allowedIn: { collections: ['pages'], topLevel: true },
}

export const PRICED = {
  ...PRICING,
  props: {
    type: 'object',
    properties: { plan: { type: 'string' }, price: { type: 'number' } },
    required: ['plan', 'price'],
    additionalProperties: false,
  },
}

export const FEATURE = {
  props: {
    type: 'object',
    properties: { name: { type: 'string' } },
    additionalProperties: false,
  },
  slots: { default: { markdown: true } },
  allowedIn: { collections: ['pages'], topLevel: false },
}

export const page = (blocks: string) => `---\ntitle: Plans\n---\n\nLead.\n\n${blocks}`

export const pricing = (plan: string, text: string, features: readonly string[] = []) =>
  `::pricing{plan="${plan}" :cost="10"}\n${text}\n${features.map((name) => `\n:::feature{name="${name}"}\nThe ${name}.\n:::\n`).join('')}::\n`

export function crossed<Name extends OperationName>(
  name: Name,
  input: z.input<OperationByName<Name>['input']>,
  context: OperationContext,
): Promise<z.output<OperationByName<Name>['output']>> {
  const spec = OPERATIONS.find((one): one is OperationByName<Name> => one.name === name)
  if (spec === undefined) throw new Error(`no operation ${name}`)
  return cross({ handlers, audit: null }, spec, input, context)
}

export async function blockWorld() {
  const base = await setUp(PAGES)
  const call = <Name extends OperationName>(
    name: Name,
    input: z.input<OperationByName<Name>['input']>,
  ) => crossed(name, input, base.context())
  const asPerson = <Name extends OperationName>(
    name: Name,
    input: z.input<OperationByName<Name>['input']>,
  ) => crossed(name, input, base.context(base.person))
  const approved = async (changeset: string) => {
    const asked = await call('request_review', { changeset })
    const read = await call('get_changeset', { id: changeset })
    const seen = {
      generation: read.changeset?.generation ?? -1,
      hash: read.hash ?? '',
      base: read.base ?? { releaseId: null, activationSeq: -1 },
    }
    const decided = await asPerson('approve_review', {
      id: asked.changesetReview?.id ?? '',
      seen,
    })
    if (decided.outcome !== 'approved') throw new Error(JSON.stringify([asked, decided]))
    return seen.generation
  }
  const activate = async (changeset: string, generation: number) =>
    asPerson('activate_changeset', { id: changeset, generation })
  const live = async (changeset: string) => {
    const activated = await activate(changeset, await approved(changeset))
    if (activated.release === undefined) throw new Error(JSON.stringify(activated))
    return activated.release
  }
  const define = async (
    changeset: string,
    name: string,
    definition: Readonly<Record<string, unknown>>,
    revision = 0,
    proposal?: number,
  ) =>
    call('set_block_type', {
      changeset,
      name,
      revision,
      ...(proposal === undefined ? {} : { proposal }),
      ...definition,
    } as never)
  const typesLive = async () => {
    const changeset = await base.opened()
    const one = await define(changeset, 'pricing', PRICING)
    const two = await define(changeset, 'feature', FEATURE)
    if (one.outcome !== 'recorded' || two.outcome !== 'recorded') {
      throw new Error(JSON.stringify([one, two]))
    }
    await base.live(changeset)
  }
  const write = async (slug: string, markdown: string, changeset?: string) => {
    const answer = await call('create_draft', {
      collection: 'pages',
      locale: 'en',
      slug,
      markdown,
      ...(changeset === undefined ? {} : { changeset }),
    })
    if (answer.entry === undefined) throw new Error(JSON.stringify(answer))
    return answer.entry
  }
  const read = (slug: string, more: { blocks?: boolean; published?: boolean } = {}) =>
    call('get_entry', { collection: 'pages', locale: 'en', slug, formats: ['markdown'], ...more })
  const publish = async (slug: string) => {
    const found = await read(slug)
    const answer = await call('publish', {
      id: found.entry?.id ?? '',
      version: found.entry?.version ?? 0,
    })
    if (answer.outcome !== 'published') throw new Error(JSON.stringify(answer))
    return answer
  }
  const revise = async (slug: string, markdown: string) => {
    const found = await read(slug)
    const answer = await call('update_draft', {
      id: found.entry?.id ?? '',
      version: found.entry?.version ?? 0,
      markdown,
    })
    if (answer.outcome !== 'saved') throw new Error(JSON.stringify(answer))
    return answer
  }
  const blocks = async (slug: string, published = false) =>
    (await read(slug, { blocks: true, published })).blocks ?? []
  return {
    ...base,
    call,
    asPerson,
    approved,
    activate,
    live,
    define,
    typesLive,
    write,
    read,
    publish,
    revise,
    blocks,
  }
}
