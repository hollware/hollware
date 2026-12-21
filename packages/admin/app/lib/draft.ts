import { shallowRef, watch, type Ref } from 'vue'

class HeldRead<Read> {
  readonly #read: Read

  constructor(read: Read) {
    this.#read = read
  }

  get read(): Read {
    return this.#read
  }
}

export type Held<Read> = HeldRead<Read>

export interface DraftOptions<Read, Part> {
  readonly read: () => Read | undefined
  readonly at?: () => string
  readonly part: (read: Read) => Part
  readonly fill: (part: Part) => void
  readonly values: () => Part
}

export interface Draft<Read> {
  readonly settle: () => void
  readonly held: () => Held<Read> | null
  readonly typed: () => boolean
  readonly drop: () => void
  readonly reload: (read: () => Promise<boolean>) => Promise<boolean>
  readonly again: (reload: () => Promise<unknown>) => () => Promise<void>
}

interface Base<Read> {
  readonly at: string
  readonly read: Read
  readonly part: string
  readonly shown: string
}

export function createDraft<Read, Part>(options: DraftOptions<Read, Part>): Draft<Read> {
  const at = options.at ?? (() => '')
  const kept = shallowRef<Base<Read> | null>(null)
  let overtaken = false
  let form = 0
  const shown = () => JSON.stringify(options.values())

  function settle() {
    const read = options.read()
    if (read === undefined) return
    const part = options.part(read)
    const stored = JSON.stringify([read === null, part])
    const base = kept.value
    const typed = base !== null && shown() !== base.shown ? base : null
    if (typed !== null && stored !== typed.part) {
      overtaken = true
      return
    }
    overtaken = false
    if (typed === null) options.fill(part)
    kept.value = { at: at(), read, part: stored, shown: typed?.shown ?? shown() }
  }

  function drop() {
    kept.value = null
    form += 1
    settle()
  }

  return {
    settle,
    held: () => {
      const base = kept.value
      return base === null || base.at !== at() || overtaken ? null : new HeldRead(base.read)
    },
    typed: () => {
      const base = kept.value
      return base !== null && (overtaken || shown() !== base.shown)
    },
    drop,
    reload: async (read) => {
      const generation = form
      const place = at()
      const arrived = await read()
      if (form !== generation || at() !== place) return false
      if (arrived) drop()
      else {
        const base = kept.value
        if (base !== null) kept.value = { ...base, part: '', shown: shown() }
        overtaken = true
      }
      return arrived
    },
    again: (reload) => {
      const asked = [form, at()]
      return async () => {
        if (asked[0] === form && asked[1] === at()) await reload()
      }
    },
  }
}

export function useDraft<Read, Part>(options: DraftOptions<Read, Part>): Draft<Read> {
  const draft = createDraft(options)
  watch([options.read, options.at ?? (() => '')], draft.settle, { immediate: true })
  return draft
}

export interface Refetched {
  readonly refetch: () => Promise<unknown>
  readonly refresh: () => Promise<unknown>
  readonly asyncStatus: Ref<string>
  readonly status: Ref<string>
}

export async function arrived(...queries: readonly Refetched[]) {
  await Promise.all(queries.map((query) => query.refetch()))
  while (queries.some((query) => query.asyncStatus.value === 'loading')) {
    await Promise.all(
      queries
        .filter((query) => query.asyncStatus.value === 'loading')
        .map((query) => query.refresh()),
    )
  }
  return queries.every((query) => query.status.value === 'success')
}
