import * as z from 'zod'
import { NAME } from '../config/constants.ts'

export const BLOCK_LIMITS = {
  types: 100,
  slots: 8,
  instances: 500,
  migrations: 100,
  text: 200,
  bytes: 262_144,
} as const

export const blockTypeName = z
  .string()
  .regex(NAME)
  .describe('The name of a block type, as its component is written in the body: pricing-card.')

export const blockSlotName = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,62}$/)
  .describe('A slot of the block: default for its content outside any #slot, or the name of one.')

export const blockLabel = z
  .record(z.string().min(1), z.string().trim().min(1).max(BLOCK_LIMITS.text))
  .describe('The label in each locale: { "en": "Pricing card" }.')

export const blockSlot = z.strictObject({
  blocks: z
    .union([z.literal('*'), z.array(blockTypeName).max(BLOCK_LIMITS.types)])
    .default([])
    .describe('The block types the slot may hold: "*" for any, [] for none.'),
  markdown: z.boolean().default(true).describe('Whether the slot may hold Markdown.'),
  min: z.number().int().min(0).max(BLOCK_LIMITS.instances).optional(),
  max: z.number().int().min(1).max(BLOCK_LIMITS.instances).optional(),
})

export type BlockSlot = z.output<typeof blockSlot>

export const blockProps = z
  .record(z.string(), z.unknown())
  .refine((schema) => schema['type'] === 'object' && schema['additionalProperties'] === false, {
    message:
      'The props of a block are a JSON Schema with "type": "object" and "additionalProperties": false.',
  })
  .describe(
    'The JSON Schema, draft 2020-12, of its props: { "type": "object", "properties": { "plan": { "type": "string" } }, "additionalProperties": false }.',
  )

export const blockAllowedIn = z
  .strictObject({
    collections: z
      .array(z.string().min(1))
      .min(1)
      .describe('The collections whose bodies may hold it.'),
    topLevel: z
      .boolean()
      .describe('Whether it may stand in the body itself, outside the slot of another block.'),
  })
  .describe('Where the block may go.')

export const storedBlockType = z
  .strictObject({
    revision: z.number().int().min(1),
    label: blockLabel.default({}),
    description: z.string().trim().min(1).max(1000).optional(),
    props: blockProps,
    slots: z.record(blockSlotName, blockSlot).default({}),
    allowedIn: blockAllowedIn,
  })
  .superRefine((block, context) => {
    const slots = Object.entries(block.slots)
    if (slots.length > BLOCK_LIMITS.slots) {
      context.addIssue({
        code: 'custom',
        path: ['slots'],
        message: `A block has at most ${BLOCK_LIMITS.slots} slots.`,
      })
    }
    for (const [name, slot] of slots) {
      if (slot.min !== undefined && slot.max !== undefined && slot.min > slot.max) {
        context.addIssue({
          code: 'custom',
          path: ['slots', name, 'min'],
          message: `The slot ${name} holds at least ${slot.min} blocks and at most ${slot.max}.`,
        })
      }
      if (slot.blocks !== '*' && slot.blocks.length === 0 && (slot.min ?? 0) > 0) {
        context.addIssue({
          code: 'custom',
          path: ['slots', name, 'min'],
          message: `The slot ${name} holds no block type, so it cannot hold ${slot.min}.`,
        })
      }
    }
    if (new Set(block.allowedIn.collections).size !== block.allowedIn.collections.length) {
      context.addIssue({
        code: 'custom',
        path: ['allowedIn', 'collections'],
        message: 'A collection is named once.',
      })
    }
  })

export type StoredBlockType = z.output<typeof storedBlockType>

/** What a person may ask of the instances of a block type whose props change: rename, default and drop props. */
export const blockMigration = z
  .strictObject({
    rename: z
      .record(z.string().min(1), z.string().min(1))
      .default({})
      .describe('Props to rename, old name to new: { "cost": "price" }.'),
    defaults: z
      .record(z.string().min(1), z.unknown())
      .default({})
      .describe('Values for props an instance lacks: { "currency": "EUR" }.'),
    drop: z.array(z.string().min(1)).default([]).describe('Props to take out.'),
  })
  .describe('How each instance of the block changes: rename, then defaults, then drop.')

export type BlockMigration = z.output<typeof blockMigration>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The props of an instance once a migration changed them: renamed, then filled, then dropped. */
export function migratedProps(
  props: Readonly<Record<string, unknown>>,
  migration: BlockMigration,
): Record<string, unknown> {
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(props)) {
    const renamed = Object.hasOwn(migration.rename, key) ? migration.rename[key] : key
    if (renamed !== undefined) next[renamed] = value
  }
  for (const [key, value] of Object.entries(migration.defaults)) {
    if (!Object.hasOwn(next, key)) next[key] = isRecord(value) ? { ...value } : value
  }
  for (const key of migration.drop) delete next[key]
  return next
}

export interface EntryBlock {
  readonly id: string
  readonly name: string
  readonly parent: string | null
  readonly slot: string | null
  readonly path: readonly number[]
  readonly hash: string
}
