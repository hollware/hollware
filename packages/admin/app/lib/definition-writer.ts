import type { Ref } from 'vue'
import type { Messages } from '../i18n/en.ts'
import { ApiError, type Api } from './api.ts'
import type { Draft, Held } from './draft.ts'
import { saveToChangeset } from './menus.ts'

interface Answered {
  readonly outcome: string
  readonly currentRevision?: number | undefined
}

export interface DefinitionWrite<Read, Answer extends Answered> {
  readonly form: Draft<Read>
  readonly reads: () => Promise<boolean>
  readonly revision: () => number
  readonly title: string
  readonly done: string
  readonly send: (changeset: string, held: Held<Read>) => Promise<Answer>
  readonly refusal: (answer: Answer) => string | null
  readonly start: () => void
  readonly seen?: (answer: Answer) => void
}

export interface Notice {
  readonly title: string
  readonly description?: string
  readonly color: 'error' | 'warning' | 'success'
  readonly actions?: {
    readonly label: string
    readonly onClick?: () => void
    readonly to?: { readonly path: string; readonly query: { readonly id: string } }
  }[]
}

export interface WriterDeps {
  readonly api: Api
  readonly text: () => Messages['definition']
  readonly chosen: () => string
  readonly pick: (changeset: string) => Promise<unknown>
  readonly notify: (notice: Notice) => void
  readonly busy: Ref<boolean>
}

export function definitionWriter({ api, text, chosen, pick, notify, busy }: WriterDeps) {
  function describe(error: unknown) {
    return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
  }

  function failed(error: unknown) {
    notify({ title: text().notSaved, description: describe(error), color: 'error' })
  }

  function refused<Read>(
    description: string,
    form: Draft<Read> | null,
    reads: () => Promise<boolean>,
  ) {
    const again =
      form === null
        ? null
        : form.again(async () => {
            if (busy.value) return
            busy.value = true
            try {
              await form.reload(reads)
            } finally {
              busy.value = false
            }
          })
    notify({
      title: text().notSaved,
      description,
      color: 'warning',
      ...(again === null
        ? {}
        : { actions: [{ label: text().reload, onClick: () => void again() }] }),
    })
  }

  async function write<Read, Answer extends Answered>(input: DefinitionWrite<Read, Answer>) {
    const { form, reads } = input
    const held = form.held()
    if (held === null) return refused(text().conflict(input.revision()), form, reads)
    const asked = chosen()
    busy.value = true
    input.start()
    try {
      const { changeset, answer } = await saveToChangeset(api, asked, input.title, (one) =>
        input.send(one, held),
      )
      if (asked !== changeset) await pick(changeset)
      input.seen?.(answer)
      if (answer.outcome === 'recorded' || answer.outcome === 'unchanged') {
        await form.reload(reads)
        notify({
          title: answer.outcome === 'unchanged' ? text().unchanged : input.done,
          color: 'success',
          actions: [
            { label: text().openChangeset, to: { path: '/changesets', query: { id: changeset } } },
          ],
        })
      } else if (answer.outcome === 'conflict') {
        refused(text().conflict(answer.currentRevision ?? 0), form, reads)
      } else {
        const refusal = input.refusal(answer)
        if (refusal !== null) refused(refusal, null, reads)
      }
    } catch (error) {
      failed(error)
    } finally {
      busy.value = false
    }
  }

  return { describe, failed, write }
}
