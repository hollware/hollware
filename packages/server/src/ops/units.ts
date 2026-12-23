import {
  fieldHashes,
  HollwareError,
  withFrontmatter,
  type HashedSection,
  type SectionPin,
} from '@hollware/core'
import type { EntryView, RevisionUnits } from '../ports.ts'
import { actorOf } from './actor.ts'
import { conflictAt } from './answers.ts'
import { collectionOfEntry } from './collections.ts'
import { findForChange, revise } from './revise.ts'
import { firstSections } from './sections.ts'
import type { OperationContext, OperationHandler } from './types.ts'

const ATTEMPTS = 3

type UnitAnswer = Omit<Awaited<ReturnType<OperationHandler<'update_section'>>>, 'receipt'>

type Plan =
  | {
      readonly markdown: string
      readonly pins?: (next: readonly HashedSection[]) => readonly SectionPin[]
    }
  | { readonly stale: readonly string[] }

interface Target {
  readonly id: string
  readonly changeset?: string | undefined
}

async function unitsFor(context: OperationContext, found: EntryView): Promise<RevisionUnits> {
  const stored = await context.store.unitsOf(context.site.key, found.revision.id)
  if (stored !== null) return stored
  const collection = collectionOfEntry(context.site, found.entry)
  return {
    schemaVersion: '',
    fieldHashes: await fieldHashes(found.revision.frontmatter),
    sections: await firstSections(
      context.site,
      collection,
      found.entry.id,
      found.revision.markdown,
    ),
  }
}

async function changeUnits(
  context: OperationContext,
  target: Target,
  plan: (found: EntryView, units: RevisionUnits) => Promise<Plan>,
): Promise<UnitAnswer> {
  const actor = actorOf(context)
  for (let attempt = 1; ; attempt++) {
    const found = await findForChange(context, target.id, target.changeset)
    if (found === null) return { outcome: 'not_found' }
    const planned = await plan(found, await unitsFor(context, found))
    if ('stale' in planned) {
      return {
        outcome: 'conflict',
        conflict: {
          ...conflictAt(found.entry.version, found.entry.headRevision),
          stale: [...planned.stale],
        },
      }
    }
    const answer = await revise(context, {
      actor,
      found,
      version: found.entry.version,
      markdown: planned.markdown,
      changeset: target.changeset,
      ...(planned.pins === undefined ? {} : { pins: planned.pins }),
    })
    if (answer.outcome === 'conflict' && attempt < ATTEMPTS) continue
    if (answer.outcome === 'ambiguous') {
      throw new HollwareError(
        'internal',
        'A change of one section left the sections ambiguous.',
        'Save the whole file with update_draft.',
      )
    }
    return { ...answer, outcome: answer.outcome }
  }
}

interface Piece {
  readonly id: string | null
  readonly heading?: string | null
  readonly markdown: string
  readonly kept: boolean
}

interface Body {
  readonly head: string
  readonly pieces: readonly Piece[]
}

function bodyOf(found: EntryView, units: RevisionUnits): Body {
  const { markdown } = found.revision
  return {
    head: markdown.slice(0, units.sections[0]?.mdStart),
    pieces: units.sections.map((section) => ({
      id: section.id,
      heading: section.heading,
      markdown: markdown.slice(section.mdStart, section.mdEnd),
      kept: true,
    })),
  }
}

function shapeError(split: number): HollwareError {
  return new HollwareError(
    'invalid_input',
    'The body would not split into the sections asked for.',
    `Give the Markdown of one section: its heading first, at a level from 1 to ${split}, and no other heading at that level or above. Change the whole file with update_draft.`,
  )
}

function blankLead(
  sections: readonly { readonly heading?: string | null; readonly markdown: string }[],
): number {
  const [first] = sections
  return first?.heading === null && first.markdown.trim() === '' ? 1 : 0
}

function planOf(context: OperationContext, found: EntryView, body: Body): Plan {
  const split = collectionOfEntry(context.site, found.entry).body.split
  const { pieces } = body
  const lead = blankLead(pieces)
  const shaped = pieces.slice(lead)
  const leadId = lead === 1 ? (pieces[0]?.id ?? null) : null
  return {
    markdown: body.head + pieces.map((piece) => piece.markdown.replace(/\n*$/u, '\n')).join('\n'),
    pins: (next) => {
      const skip = blankLead(next)
      if (next.length - skip !== shaped.length) throw shapeError(split)
      const leadPin = skip === 1 && leadId !== null ? [{ index: 0, id: leadId }] : []
      return [
        ...leadPin,
        ...shaped.flatMap((piece, at) => {
          const index = at + skip
          if (piece.kept && next[index]?.markdown.trimEnd() !== piece.markdown.trimEnd()) {
            throw shapeError(split)
          }
          return piece.id === null ? [] : [{ index, id: piece.id }]
        }),
      ]
    },
  }
}

function indexOf(units: RevisionUnits, id: string, hash: string): number {
  return units.sections.findIndex((section) => section.id === id && section.hash === hash)
}

function anchorOf(pieces: readonly Piece[], after: string | null): number {
  if (after !== null) {
    const index = pieces.findIndex((piece) => piece.id === after)
    return index === -1 ? -1 : index + 1
  }
  return pieces[0]?.heading === null ? 1 : 0
}

export const updateSection: OperationHandler<'update_section'> = (input, context) =>
  changeUnits(context, input, async (found, units) => {
    const body = bodyOf(found, units)
    const index = indexOf(units, input.section, input.hash)
    if (index === -1) return { stale: [input.section] }
    const pieces = body.pieces.with(index, {
      id: input.section,
      heading: body.pieces[index]?.heading ?? null,
      markdown: input.markdown,
      kept: false,
    })
    return planOf(context, found, { head: body.head, pieces })
  })

export const insertSection: OperationHandler<'insert_section'> = (input, context) =>
  changeUnits(context, input, async (found, units) => {
    const body = bodyOf(found, units)
    const at = anchorOf(body.pieces, input.after)
    if (at === -1) return { stale: [String(input.after)] }
    const pieces = body.pieces.toSpliced(at, 0, { id: null, markdown: input.markdown, kept: false })
    return planOf(context, found, { head: body.head, pieces })
  })

export const moveSection: OperationHandler<'move_section'> = (input, context) =>
  changeUnits(context, input, async (found, units) => {
    if (input.after === input.section) {
      throw new HollwareError(
        'invalid_input',
        `A section cannot go after itself: ${input.section}.`,
        'Name as after another section of the entry, or null to put it first.',
      )
    }
    const body = bodyOf(found, units)
    const index = indexOf(units, input.section, input.hash)
    if (index === -1) return { stale: [input.section] }
    const rest = body.pieces.toSpliced(index, 1)
    const at = anchorOf(rest, input.after)
    if (at === -1) return { stale: [String(input.after)] }
    const pieces = rest.toSpliced(at, 0, ...body.pieces.slice(index, index + 1))
    return planOf(context, found, { head: body.head, pieces })
  })

export const deleteSection: OperationHandler<'delete_section'> = (input, context) =>
  changeUnits(context, input, async (found, units) => {
    const body = bodyOf(found, units)
    const index = indexOf(units, input.section, input.hash)
    if (index === -1) return { stale: [input.section] }
    return planOf(context, found, { head: body.head, pieces: body.pieces.toSpliced(index, 1) })
  })

export const updateFields: OperationHandler<'update_fields'> = (input, context) =>
  changeUnits(context, input, async (found, units) => {
    const collection = collectionOfEntry(context.site, found.entry)
    const changes = Object.entries(input.fields)
    const automatic = changes.filter(([field]) => collection.fields[field]?.automatic === true)
    if (automatic.length > 0) {
      const names = automatic.map(([field]) => field).join(', ')
      throw new HollwareError(
        'invalid_input',
        `Hollware fills ${names} of ${collection.name}: a change cannot write them.`,
        'Leave the fields Hollware fills out of fields; describe_site lists them as automatic.',
      )
    }
    const stale = changes.flatMap(([field, change]) =>
      change.hash === (units.fieldHashes[field] ?? null) ? [] : [field],
    )
    if (stale.length > 0) return { stale }
    const frontmatter = {
      ...found.revision.frontmatter,
      ...Object.fromEntries(changes.map(([field, change]) => [field, change.value])),
    }
    return { markdown: await withFrontmatter(found.revision.markdown, frontmatter) }
  })
