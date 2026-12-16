import * as z from 'zod'
import { NAME } from '../config/constants.ts'

export const RECIPE_LIMITS = {
  recipes: 50,
  nodes: 200,
  depth: 5,
  text: 200,
  url: 2048,
  bytes: 262_144,
} as const

const SPACE = z.enum(['none', 'xs', 'sm', 'md', 'lg', 'xl'])
const SIZE = z.enum(['sm', 'md', 'lg', 'xl'])
const TONE = z.enum(['default', 'muted', 'accent', 'inverse'])

const SAFE_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])

/** Whether a link of a layout may lead there: a path of the site, an anchor, or an http, https or mailto URL. */
export function isSafeHref(value: string): boolean {
  if (value.length === 0 || value.length > RECIPE_LIMITS.url || /\s/.test(value)) return false
  if (value.startsWith('#')) return true
  if (value.startsWith('/')) return !value.startsWith('//') && !value.startsWith('/\\')
  return URL.canParse(value) && SAFE_SCHEMES.has(new URL(value).protocol)
}

const fieldName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/)
  .describe('A frontmatter field of the entry.')

const literal = z
  .record(z.string().min(1), z.string().trim().min(1).max(RECIPE_LIMITS.text))
  .describe('Literal text in each locale, at most 200 characters: { "en": "Start now" }.')

const bindField = z.strictObject({ field: fieldName })
const bindText = z.strictObject({ text: literal })
const bindUrl = z.strictObject({
  url: z.string().refine(isSafeHref, {
    message: 'A URL of a layout is a path of the site, an anchor, or an http, https or mailto URL.',
  }),
})
const bindBody = z.strictObject({ body: z.literal(true) })
const bindSection = z.strictObject({
  section: z
    .string()
    .trim()
    .min(1)
    .max(RECIPE_LIMITS.text)
    .describe('The heading of a section of the body, as written.'),
})

/** What each kind of node of a recipe takes: its token props, the binds it may have, and whether it holds others. */
export const RECIPE_VOCABULARY = {
  stack: {
    props: z.strictObject({
      gap: SPACE.optional(),
      align: z.enum(['start', 'center', 'end', 'stretch']).optional(),
      width: z.enum(['content', 'wide', 'full']).optional(),
      tone: TONE.optional(),
      padding: SPACE.optional(),
    }),
    binds: [],
    children: true,
  },
  grid: {
    props: z.strictObject({
      columns: z.number().int().min(1).max(4).optional(),
      gap: SPACE.optional(),
      collapse: z.enum(['sm', 'md']).optional(),
    }),
    binds: [],
    children: true,
  },
  heading: {
    props: z.strictObject({
      level: z.number().int().min(1).max(4).optional(),
      size: SIZE.optional(),
    }),
    binds: ['field', 'text'],
    children: false,
  },
  text: {
    props: z.strictObject({ size: SIZE.optional(), tone: TONE.optional() }),
    binds: ['field', 'text'],
    children: false,
  },
  image: {
    props: z.strictObject({
      ratio: z.enum(['auto', '1:1', '4:3', '16:9']).optional(),
      fit: z.enum(['cover', 'contain']).optional(),
    }),
    binds: ['field'],
    children: false,
  },
  link: {
    props: z.strictObject({ variant: z.enum(['inline', 'plain']).optional() }),
    binds: ['field', 'url'],
    children: true,
  },
  button: {
    props: z.strictObject({ variant: z.enum(['primary', 'secondary', 'ghost']).optional() }),
    binds: ['field', 'url'],
    children: true,
  },
  spacer: { props: z.strictObject({ size: SPACE.optional() }), binds: [], children: false },
  slot: {
    props: z.strictObject({ name: z.string().regex(NAME).optional() }),
    binds: ['body', 'section'],
    children: false,
  },
} as const

export type RecipeNodeKind = keyof typeof RECIPE_VOCABULARY

export const RECIPE_NODE_KINDS = Object.keys(RECIPE_VOCABULARY) as RecipeNodeKind[]

export const recipeNodeKind = z.enum(RECIPE_NODE_KINDS as [RecipeNodeKind, ...RecipeNodeKind[]])

export const recipeBind = z
  .union([bindField, bindText, bindUrl, bindBody, bindSection])
  .describe(
    'What the node shows: { field } a frontmatter field, { text } literal text per locale, { url } a fixed link, { body: true } the whole body, { section } one section of the body by its heading.',
  )

export type RecipeBind = z.output<typeof recipeBind>

export const recipeNodeId = z
  .string()
  .regex(/^rcn_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of a node of a recipe (rcn_…), as get_recipe answers it.')

export const recipeLabel = z
  .record(z.string().min(1), z.string().trim().min(1).max(RECIPE_LIMITS.text))
  .describe('The label in each locale: { "en": "Landing page" }.')

function bindKind(bind: RecipeBind): string {
  return Object.keys(bind)[0] ?? ''
}

export const storedRecipeNode = z.strictObject({
  id: recipeNodeId,
  depth: z.number().int().min(0).max(RECIPE_LIMITS.depth),
  kind: recipeNodeKind,
  props: z.record(z.string(), z.unknown()).default({}),
  bind: recipeBind.optional(),
})

export type StoredRecipeNode = z.output<typeof storedRecipeNode>

export const storedRecipe = z
  .strictObject({
    revision: z.number().int().min(1),
    label: recipeLabel.default({}),
    nodes: z.array(storedRecipeNode).min(1).max(RECIPE_LIMITS.nodes),
  })
  .superRefine((recipe, context) => {
    const ids = new Set<string>()
    const sections = new Set<string>()
    let body = false
    let previous = -1
    let parent: RecipeNodeKind[] = []
    for (const [index, node] of recipe.nodes.entries()) {
      const at = (...path: (string | number)[]) => ['nodes', index, ...path]
      if (node.depth > previous + 1) {
        context.addIssue({
          code: 'custom',
          path: at('depth'),
          message: `A node is at most one level below the node before it, which is at depth ${previous}.`,
        })
      }
      parent = parent.slice(0, node.depth)
      const holder = node.depth === 0 ? null : parent[node.depth - 1]
      if (holder !== undefined && holder !== null && !RECIPE_VOCABULARY[holder].children) {
        context.addIssue({
          code: 'custom',
          path: at('depth'),
          message: `A ${holder} holds no other node.`,
        })
      }
      if (
        (holder === 'link' || holder === 'button') &&
        !['text', 'heading', 'image'].includes(node.kind)
      ) {
        context.addIssue({
          code: 'custom',
          path: at('kind'),
          message: `A ${holder} holds text, heading and image nodes only.`,
        })
      }
      parent[node.depth] = node.kind
      if (ids.has(node.id)) {
        context.addIssue({
          code: 'custom',
          path: at('id'),
          message: `The id ${node.id} names another node of the recipe.`,
        })
      }
      ids.add(node.id)
      previous = node.depth
      const vocabulary = RECIPE_VOCABULARY[node.kind]
      const props = vocabulary.props.safeParse(node.props)
      if (!props.success) {
        for (const issue of props.error.issues) {
          context.addIssue({
            code: 'custom',
            path: at('props', ...issue.path.map(String)),
            message: issue.message,
          })
        }
      }
      if (node.bind === undefined) {
        if (node.kind !== 'slot' && vocabulary.binds.length > 0) {
          context.addIssue({
            code: 'custom',
            path: at('bind'),
            message: `A ${node.kind} needs a bind: ${vocabulary.binds.join(' or ')}.`,
          })
        }
        continue
      }
      const kind = bindKind(node.bind)
      if (!(vocabulary.binds as readonly string[]).includes(kind)) {
        context.addIssue({
          code: 'custom',
          path: at('bind'),
          message: `A ${node.kind} takes ${vocabulary.binds.length === 0 ? 'no bind' : `a bind of ${vocabulary.binds.join(' or ')}`}, not ${kind}.`,
        })
      }
      if ('body' in node.bind) {
        if (body || sections.size > 0) {
          context.addIssue({
            code: 'custom',
            path: at('bind'),
            message: 'A recipe shows the body once, and not beside a section of it.',
          })
        }
        body = true
      }
      if ('section' in node.bind) {
        if (body || sections.has(node.bind.section)) {
          context.addIssue({
            code: 'custom',
            path: at('bind'),
            message: 'A recipe shows each section once, and none beside the whole body.',
          })
        }
        sections.add(node.bind.section)
      }
    }
  })

export type StoredRecipe = z.output<typeof storedRecipe>

export const storedLayout = z.strictObject({
  revision: z.number().int().min(1),
  default: z.string().regex(NAME).nullable(),
  field: fieldName.nullable(),
})

export type StoredLayout = z.output<typeof storedLayout>

/** The fields a recipe binds. */
export function boundFields(recipe: StoredRecipe): string[] {
  return [
    ...new Set(
      recipe.nodes.flatMap((node) =>
        node.bind !== undefined && 'field' in node.bind ? [node.bind.field] : [],
      ),
    ),
  ]
}

/** What a problem of a layout is about, whatever its message says: the same identity is the same problem. */
export type LayoutProblemIdentity = readonly [
  rule: 'collection' | 'field' | 'binds' | 'recipe',
  collection: string,
  recipe: string | null,
  field: string | null,
]

/** A problem of a layout: where, what, how to fix it, and its identity. */
export interface LayoutProblem {
  readonly path: string
  readonly message: string
  readonly fix: string
  readonly identity: LayoutProblemIdentity
}

function layoutIdentity(...identity: LayoutProblemIdentity): LayoutProblemIdentity {
  return identity
}

/** What the layouts of a site name that it lacks: a collection, or a field or recipe of one it reaches. */
export function layoutProblems(site: {
  readonly key: string
  readonly collections: ReadonlyMap<
    string,
    {
      readonly fields: Readonly<Record<string, unknown>>
      readonly edition?: {
        readonly family: string
        readonly key: string
        readonly state: string
      } | null
    }
  >
  readonly recipes: Readonly<Record<string, unknown>>
  readonly layouts: Readonly<Record<string, unknown>>
}): LayoutProblem[] {
  const fix = 'Change it with set_layout in a ChangeSet.'
  const unknown = Object.entries(site.layouts).flatMap(([collection, raw]) =>
    storedLayout.safeParse(raw).success && !site.collections.has(collection)
      ? [
          {
            path: `sites.${site.key}.layouts.${collection}`,
            message: `names ${JSON.stringify(collection)}, which is no collection of the site`,
            fix,
            identity: layoutIdentity('collection', collection, null, null),
          },
        ]
      : [],
  )
  const reached = [...site.collections].flatMap(([name, { fields, edition }]) => {
    const owner =
      Object.hasOwn(site.layouts, name) || edition === undefined || edition === null
        ? name
        : edition.family
    const layout = storedLayout.safeParse(site.layouts[owner])
    if (!layout.success || edition?.state === 'deleted') return []
    const at = `sites.${site.key}.layouts.${owner}`
    const of =
      owner === name || edition === undefined || edition === null
        ? 'the collection'
        : `the version ${JSON.stringify(edition.key)} of the collection`
    const problems: LayoutProblem[] = []
    if (layout.data.field !== null && !Object.hasOwn(fields, layout.data.field)) {
      problems.push({
        path: `${at}.field`,
        message: `is ${JSON.stringify(layout.data.field)}, which is no field of ${of}`,
        fix,
        identity: layoutIdentity('field', name, null, layout.data.field),
      })
    }
    const named = layout.data.default
    if (named === null) return problems
    const recipe = storedRecipe.safeParse(site.recipes[named])
    if (!recipe.success) return problems
    for (const field of boundFields(recipe.data)) {
      if (!Object.hasOwn(fields, field)) {
        problems.push({
          path: `${at}.default`,
          message: `is ${JSON.stringify(named)}, which binds ${JSON.stringify(field)}, no field of ${of}`,
          fix: 'Bind fields the collection has, or name another recipe.',
          identity: layoutIdentity('binds', name, named, field),
        })
      }
    }
    return problems
  })
  const missing = Object.entries(site.layouts).flatMap(([collection, raw]) => {
    const layout = storedLayout.safeParse(raw)
    if (!layout.success || !site.collections.has(collection)) return []
    const named = layout.data.default
    if (named === null || storedRecipe.safeParse(site.recipes[named]).success) return []
    return [
      {
        path: `sites.${site.key}.layouts.${collection}.default`,
        message: `is ${JSON.stringify(named)}, which is no recipe of the site`,
        fix: 'Set the recipe with set_recipe first, or name another.',
        identity: layoutIdentity('recipe', collection, named, null),
      },
    ]
  })
  return [...unknown, ...reached, ...missing]
}
