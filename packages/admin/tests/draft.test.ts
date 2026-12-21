import { describe, expect, it } from 'vite-plus/test'
import { computed, nextTick, ref } from 'vue'

import { arrived, useDraft } from '../app/lib/draft.ts'

interface Stored {
  readonly revision: number
  readonly title: string
}

function form(first: Stored | undefined) {
  const read = ref<Stored | undefined>(first)
  const place = ref('live')
  const title = ref('')
  const draft = useDraft({
    read: () => read.value,
    at: () => place.value,
    part: (stored) => stored.title,
    fill: (stored) => {
      title.value = stored
    },
    values: () => title.value,
  })
  const arrives = async (stored: Stored | undefined, at = place.value) => {
    place.value = at
    read.value = stored
    await nextTick()
  }
  const state = () => [title.value, draft.held()?.read.revision ?? null]
  return { draft, title, arrives, state }
}

describe('a form over something others change too', () => {
  it('shows what is stored, and each newer read while nobody typed', async () => {
    const { arrives, state } = form(undefined)
    expect(state()).toEqual(['', null])

    await arrives({ revision: 1, title: 'One' })
    expect(state()).toEqual(['One', 1])

    await arrives({ revision: 2, title: 'Two' })
    expect(state()).toEqual(['Two', 2])
  })

  it('keeps what was typed once what it shows changed, and has no revision to save it at', async () => {
    const { title, arrives, state } = form({ revision: 1, title: 'One' })
    title.value = 'Mine'

    await arrives({ revision: 2, title: 'Theirs' })
    expect(state()).toEqual(['Mine', null])
    await arrives({ revision: 3, title: 'One' })
    expect(state()).toEqual(['Mine', 3])
  })

  it('moves what was typed to the newer revision while what it shows is the same', async () => {
    const { title, arrives, state } = form({ revision: 1, title: 'One' })
    title.value = 'Mine'

    await arrives({ revision: 2, title: 'One' })

    expect(state()).toEqual(['Mine', 2])
  })

  it('carries what was typed to a ChangeSet that holds the same, and holds nothing over another', async () => {
    const { title, arrives, state } = form({ revision: 1, title: 'One' })
    title.value = 'Mine'

    await arrives(undefined, 'chs_1')
    expect(state()).toEqual(['Mine', null])
    await arrives({ revision: 1, title: 'One' })
    expect(state()).toEqual(['Mine', 1])
    await arrives({ revision: 1, title: 'Of the ChangeSet' }, 'chs_2')
    expect(state()).toEqual(['Mine', null])
  })

  it('shows what was saved once it is read again, whatever was typed', async () => {
    const { draft, title, arrives, state } = form({ revision: 1, title: 'One' })
    title.value = 'mine'

    const read = await draft.reload(async () => {
      await arrives({ revision: 2, title: 'Mine' })
      return true
    })

    expect([read, ...state()]).toEqual([true, 'Mine', 2])
  })

  it('keeps what was typed when the read fails, and saves it over nothing', async () => {
    const { draft, title, state } = form({ revision: 1, title: 'One' })
    title.value = 'mine'

    const read = await draft.reload(async () => false)

    expect([read, ...state()]).toEqual([false, 'mine', null])
  })

  it('keeps a word typed back to what was stored before a save whose read failed', async () => {
    const { draft, title, arrives, state } = form({ revision: 1, title: 'One' })
    title.value = 'Two'

    await draft.reload(async () => false)
    title.value = 'One'
    await arrives({ revision: 2, title: 'Two' })

    expect(state()).toEqual(['One', null])
  })

  it('does not take a read that went back to the old content after a save whose read failed', async () => {
    const { draft, title, arrives, state } = form({ revision: 1, title: 'One' })
    title.value = 'Two'

    await draft.reload(async () => false)
    title.value = 'Three'
    await arrives({ revision: 3, title: 'One' })

    expect(state()).toEqual(['Three', null])
  })

  it('does not take another content at the revision it was typed over for its own', async () => {
    const { title, arrives, state } = form({ revision: 1, title: 'One' })
    title.value = 'Mine'

    await arrives({ revision: 1, title: 'Made again' })

    expect(state()).toEqual(['Mine', null])
  })

  it('tells something empty from nothing', async () => {
    const read = ref<{ rows: string[] } | null>({ rows: [] })
    const rows = ref<string[]>([])
    const draft = useDraft({
      read: () => read.value,
      part: (stored) => stored?.rows ?? [],
      fill: (stored) => {
        rows.value = stored
      },
      values: () => rows.value,
    })
    rows.value = ['typed']

    read.value = null
    await nextTick()

    expect([rows.value, draft.held()]).toEqual([['typed'], null])
  })

  it('loads again only for the form and the ChangeSet that asked', async () => {
    const { draft, arrives } = form({ revision: 1, title: 'One' })
    const asked: string[] = []
    const ask = (name: string) =>
      draft.again(async () => {
        asked.push(name)
      })

    const here = ask('here')
    await here()
    const before = ask('before the form was dropped')
    draft.drop()
    await before()
    const there = ask('in another ChangeSet')
    await arrives({ revision: 1, title: 'One' }, 'chs_1')
    await there()

    expect(asked).toEqual(['here'])
  })

  it('ignores a failed reload that belongs to the previous form', async () => {
    const { draft, state, arrives } = form({ revision: 1, title: 'One' })
    const pending = Promise.withResolvers<boolean>()
    const reading = draft.reload(() => pending.promise)
    await arrives({ revision: 2, title: 'Two' }, 'other')
    draft.drop()
    pending.resolve(false)
    await reading
    expect(state()).toEqual(['Two', 2])
  })

  it('judges both current reads after the slower one settles', async () => {
    const status = ref('error')
    const query = {
      status,
      asyncStatus: ref('idle'),
      refetch: async () => ({ status: 'error' }),
      refresh: async () => ({ status: 'success' }),
    }
    const slow = {
      ...query,
      refetch: async () => {
        await nextTick()
        status.value = 'success'
        return { status: 'success' }
      },
    }
    expect(await arrived(query, slow)).toBe(true)
  })

  it('arrived once every read did', async () => {
    const read = (status: string) => ({
      status: ref(status),
      refetch: async () => ({ status }),
      refresh: async () => ({ status }),
      asyncStatus: ref('idle'),
    })
    expect(await arrived(read('success'), read('success'))).toBe(true)
    expect(await arrived(read('success'), read('error'))).toBe(false)
    expect(await arrived(read('error'), read('success'))).toBe(false)
  })

  it('arrived only once the read that took the place of its own did, not with what was there before', async () => {
    const asyncStatus = ref('idle')
    const asked: string[] = []
    const reads = [{ status: 'success' }, { status: 'error' }]
    const status = ref('success')
    const query = {
      status,
      refetch: async () => {
        asked.push('refetch')
        asyncStatus.value = 'loading'
        return { status: 'success' }
      },
      refresh: async () => {
        asked.push('refresh')
        if (reads.length === 1) asyncStatus.value = 'idle'
        status.value = reads.shift()?.status ?? 'success'
        return { status: status.value }
      },
      asyncStatus,
    }

    expect([await arrived(query), asked]).toEqual([false, ['refetch', 'refresh', 'refresh']])
  })

  it('tells, as it changes, whether it holds what was typed over what it shows', async () => {
    const { draft, title, arrives } = form({ revision: 1, title: 'One' })
    const typed = computed(() => draft.typed())
    const seen = [typed.value]
    title.value = 'Mine'
    seen.push(typed.value)
    title.value = 'One'
    seen.push(typed.value)
    title.value = 'Mine'
    await arrives({ revision: 1, title: 'Theirs' }, 'chs_1')
    seen.push(typed.value)
    draft.drop()
    seen.push(typed.value)
    await draft.reload(async () => false)
    seen.push(typed.value)

    expect([seen, title.value]).toEqual([[false, true, false, true, false, true], 'Theirs'])
  })

  it('drops what was typed for what is stored now', async () => {
    const { draft, title, arrives, state } = form({ revision: 1, title: 'One' })
    title.value = 'Mine'
    await arrives({ revision: 2, title: 'Theirs' })

    draft.drop()

    expect(state()).toEqual(['Theirs', 2])
  })

  it('is not typed in when the form shows what is stored in other words', async () => {
    const read = ref({ widths: [320, 640] })
    const shown = ref('')
    const draft = useDraft<{ widths: number[] }, readonly (number | string)[]>({
      read: () => read.value,
      part: ({ widths }) => widths,
      fill: (widths) => {
        shown.value = widths.join(', ')
      },
      values: () => [shown.value],
    })

    read.value = { widths: [800] }
    await nextTick()

    expect([shown.value, draft.held()?.read]).toEqual(['800', { widths: [800] }])
  })
})
