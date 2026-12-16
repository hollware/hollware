import { canonicalJson, HollwareError } from '@hollware/core'
import type { OperationContext } from './types.ts'

interface Held {
  readonly family: string
  readonly key: string
  readonly state: unknown
  readonly edition: string
  readonly collection: string
  readonly aliased: boolean
}

function recordAt(value: unknown, key: string): Readonly<Record<string, unknown>> {
  const found: unknown =
    typeof value === 'object' && value !== null ? Reflect.get(value, key) : null
  return typeof found === 'object' && found !== null ? (found as Record<string, unknown>) : {}
}

function heldIn(definition: unknown): Map<string, Held> {
  const held = new Map<string, Held>()
  const collections = recordAt(definition, 'collections')
  for (const [family, raw] of Object.entries(recordAt(definition, 'contentVersions'))) {
    const aliases = new Set(Object.values(recordAt(raw, 'aliases')))
    for (const [name, edition] of Object.entries(recordAt(raw, 'versions'))) {
      const fields = recordAt({ edition }, 'edition')
      const key = fields['key']
      held.set(name, {
        family,
        key: String(key),
        state: fields['state'],
        edition: canonicalJson(edition),
        collection: canonicalJson(collections[name] ?? null),
        aliased: aliases.has(key),
      })
    }
  }
  return held
}

interface Moved {
  readonly name: string
  readonly family: string
  readonly key: string
  readonly owned: boolean
  readonly ends: boolean
}

function movedOf(before: unknown, after: unknown, created: string | undefined): Moved[] {
  const was = heldIn(before)
  const now = heldIn(after)
  const moved: Moved[] = []
  for (const [name, one] of was) {
    if (one.state !== 'preparing') continue
    const next = now.get(name)
    const same =
      next !== undefined &&
      next.edition === one.edition &&
      next.collection === one.collection &&
      (next.aliased === one.aliased || !next.aliased)
    if (same) continue
    const ends = next === undefined || next.state === 'deleted'
    moved.push({ name, family: one.family, key: one.key, owned: true, ends })
  }
  for (const [name, one] of now) {
    if (one.state !== 'preparing' || name === created) continue
    if (was.get(name)?.state === 'preparing') continue
    moved.push({ name, family: one.family, key: one.key, owned: false, ends: false })
  }
  return moved
}

export async function preparingHeld(
  context: OperationContext,
  before: unknown,
  after: unknown,
  created?: string,
): Promise<void> {
  const moved = movedOf(before, after, created)
  if (moved.length === 0) return
  const running = await context.store.copiesRunning(context.site.key)
  for (const one of moved) {
    const named = `The version ${JSON.stringify(one.key)} of ${JSON.stringify(one.family)}`
    const operation = running.get(one.name)
    if (!one.owned) {
      throw new HollwareError(
        'conflict',
        `${named} would be preparing again, and no copy would fill it.`,
        'Create the version again with create_content_version and another key.',
      )
    }
    if (operation !== undefined) {
      throw new HollwareError(
        'conflict',
        `${named} is preparing: the copy of the operation ${operation} fills it, and only the copy changes it, to ready or deleted.`,
        `Wait until the operation ${operation} ends, as get_operation answers, or end it with cancel_operation, which deletes the version.`,
      )
    }
    if (!one.ends) {
      throw new HollwareError(
        'conflict',
        `${named} is preparing, and no copy fills it: it can only be deleted.`,
        'Delete it with delete_content_version.',
      )
    }
  }
}
