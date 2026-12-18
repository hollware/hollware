import type { Api } from './api.ts'

export type OverKind = 'menus' | 'recipes' | 'blocks'

export interface Over<Value> {
  readonly proposed: number
  readonly live: Value | null
}

export type Reconciling<Value> = Value & { readonly over?: Over<Value> }

export interface ReadOver<Answer, Value> {
  readonly answer: Answer
  readonly value: Reconciling<Value> | null
}

export async function readOver<Answer, Value extends { readonly revision: number }>(
  api: Api,
  kind: OverKind,
  name: string,
  changeset: string | null,
  read: (changeset: string | null) => Promise<Answer>,
  valueOf: (answer: Answer) => Value | null,
): Promise<ReadOver<Answer, Value>> {
  const [answer, listed] = await Promise.all([
    read(changeset),
    changeset === null ? null : api.call('get_changeset', { id: changeset, limit: 1 }),
  ])
  const value = valueOf(answer)
  if (listed?.[kind]?.some((change) => change.name === name && change.stale) !== true) {
    return { answer, value }
  }
  const live = valueOf(await read(null))
  const shown = value ?? live
  return {
    answer,
    value:
      shown === null
        ? null
        : {
            ...shown,
            revision: live?.revision ?? 0,
            over: { proposed: value?.revision ?? 0, live },
          },
  }
}

export function revisionOf(held: Reconciling<{ readonly revision: number }> | null): {
  readonly revision: number
  readonly proposal?: number
} {
  return {
    revision: held?.revision ?? 0,
    ...(held?.over === undefined ? {} : { proposal: held.over.proposed }),
  }
}

export function proposedRevision(held: Reconciling<{ readonly revision: number }> | null): number {
  return held?.over?.proposed ?? held?.revision ?? 0
}
