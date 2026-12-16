import { describe, expect, it } from 'vite-plus/test'
import { en } from '../app/i18n/en.ts'
import { es } from '../app/i18n/es.ts'
import {
  actionsOf,
  changeText,
  definitionChangeText,
  definitionKey,
  definitionList,
  everyItemRead,
  pagedItems,
  pagesOf,
  itemAt,
  readKey,
  withPage,
  definitionSource,
  layoutWarningText,
  menuChangeText,
  scheduledInstant,
  undoneBy,
  untilRead,
  versionChangeText,
  type ChangesetRead,
} from '../app/lib/changesets.ts'
import { forget, heldFor, keptPicks, picked, settlementKey } from '../app/lib/settlements.ts'

const HASH = 'a'.repeat(64)
const BASE = { releaseId: null, activationSeq: 4 }
const OPEN = {
  id: 'chs_01JAB3XQ8ZK4M6N2P5R7S9T0VX',
  title: 'Summer campaign',
  status: 'open' as const,
  createdBy: 'usr_ana',
  createdAt: '2026-12-12T10:00:00.000Z',
  updatedAt: '2026-12-12T10:00:00.000Z',
  abandonedAt: null,
  activatedAt: null,
  releaseId: null,
  generation: 3,
}
const ITEM = {
  entry: {
    id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VX',
    collection: 'blog',
    locale: 'en',
    slug: 'summer',
    parent: null,
    slugPath: 'summer',
    position: null,
    translationGroup: null,
    status: 'draft' as const,
    version: 1,
    frontmatter: { title: 'Summer' },
    tags: [],
    hasUnpublishedChanges: true,
    publishedAt: null,
    scheduledAt: null,
    deletedAt: null,
    updatedAt: '2026-12-12T10:00:00.000Z',
  },
  revision: 'rev_01JAB3XQ8ZK4M6N2P5R7S9T0VX',
  born: true,
  changes: ['created' as const],
  movedFrom: null,
  stale: false,
  checks: null,
}
const PENDING = {
  id: 'rvw_01JAB3XQ8ZK4M6N2P5R7S9T0VX',
  changeset: OPEN.id,
  status: 'pending' as const,
  generation: 3,
  hash: HASH,
  requestedBy: 'usr_ana',
  requestedAt: '2026-12-12T11:00:00.000Z',
  decidedBy: null,
  decidedAt: null,
  decision: null,
  base: null,
  note: null,
}
const approval = (status: 'valid' | 'void') => ({
  review: PENDING.id,
  status,
  reason: status === 'void' ? ('production_moved' as const) : null,
  generation: 3,
  hash: HASH,
  base: BASE,
  decision: 1,
  decidedBy: 'usr_olga',
  decidedAt: '2026-12-12T12:00:00.000Z',
})

function read(over: Partial<ChangesetRead>): ChangesetRead {
  return {
    outcome: 'ok',
    changeset: OPEN,
    hash: HASH,
    base: BASE,
    review: null,
    approval: null,
    scheduled: null,
    items: [ITEM],
    total: 1,
    nextCursor: null,
    ...over,
  }
}

const OWNER = {
  scopes: ['content:read', 'content:write', 'content:publish'],
  signIn: 'google',
  decideWith: null,
}
const ANOTHER_WAY = { ...OWNER, decideWith: ['passkey'] }
const AUTHOR = { ...OWNER, scopes: ['content:read', 'content:write'] }

describe('what a person may do with a ChangeSet', () => {
  it('asks for a review of an open ChangeSet with changes, and abandons it', () => {
    expect(actionsOf(read({}), AUTHOR)).toEqual([
      { action: 'requestReview', off: null },
      { action: 'abandon', off: null },
    ])
    expect(actionsOf(read({ items: [], total: 0 }), AUTHOR)).toEqual([
      { action: 'requestReview', off: 'empty' },
      { action: 'abandon', off: null },
    ])
    expect(
      actionsOf(
        read({
          items: [],
          total: 0,
          versions: [{ collection: 'docs', contentVersion: '2.x', alias: 'stable', was: '1.x' }],
        }),
        AUTHOR,
      ),
    ).toEqual([
      { action: 'requestReview', off: null },
      { action: 'abandon', off: null },
    ])
    expect(
      actionsOf(
        read({
          items: [],
          total: 0,
          menus: [
            { name: 'main', change: 'created', revision: 1, liveRevision: null, stale: false },
          ],
        }),
        AUTHOR,
      ),
    ).toEqual([
      { action: 'requestReview', off: null },
      { action: 'abandon', off: null },
    ])
    const definition = {
      name: 'offer',
      change: 'created' as const,
      revision: 1,
      liveRevision: null,
      stale: false,
    }
    expect(
      ['recipes', 'layouts', 'blocks'].map(
        (kind) => actionsOf(read({ items: [], total: 0, [kind]: [definition] }), AUTHOR)[0],
      ),
    ).toEqual([
      { action: 'requestReview', off: null },
      { action: 'requestReview', off: null },
      { action: 'requestReview', off: null },
    ])
    expect(actionsOf(read({}), { ...OWNER, scopes: ['content:read'] })).toEqual([
      { action: 'requestReview', off: 'scope' },
      { action: 'abandon', off: 'scope' },
    ])
  })

  it('decides a pending review only with content:publish, and approves only signed in a way the installation asks for', () => {
    expect(actionsOf(read({ review: PENDING }), OWNER)).toEqual([
      { action: 'approve', off: null },
      { action: 'requestChanges', off: null },
      { action: 'abandon', off: null },
    ])
    expect(
      actionsOf(read({ review: PENDING }), { ...OWNER, decideWith: ['passkey', 'google'] })[0],
    ).toEqual({ action: 'approve', off: null })
    expect(actionsOf(read({ review: PENDING }), ANOTHER_WAY).slice(0, 2)).toEqual([
      { action: 'approve', off: 'signIn' },
      { action: 'requestChanges', off: null },
    ])
    expect(actionsOf(read({ review: PENDING }), AUTHOR).slice(0, 2)).toEqual([
      { action: 'approve', off: 'scope' },
      { action: 'requestChanges', off: 'scope' },
    ])
  })

  it('approves only once every entry is read, and leaves the other actions and other reasons as they are', () => {
    const pending = actionsOf(read({ review: PENDING }), OWNER)
    expect([untilRead(pending, false), untilRead(pending, true)]).toEqual([
      [
        { action: 'approve', off: 'unread' },
        { action: 'requestChanges', off: null },
        { action: 'abandon', off: null },
      ],
      pending,
    ])
    expect(untilRead(actionsOf(read({ review: PENDING }), AUTHOR), false)[0]).toEqual({
      action: 'approve',
      off: 'scope',
    })
  })

  it('puts an approved ChangeSet live now or at a time, signed in a way the installation asks for, and asks again once void', () => {
    expect(actionsOf(read({ approval: approval('valid') }), OWNER)).toEqual([
      { action: 'activate', off: null },
      { action: 'schedule', off: null },
      { action: 'abandon', off: null },
    ])
    expect(actionsOf(read({ approval: approval('valid') }), ANOTHER_WAY).slice(0, 2)).toEqual([
      { action: 'activate', off: 'signIn' },
      { action: 'schedule', off: 'signIn' },
    ])
    expect(actionsOf(read({ approval: approval('void') }), OWNER)).toEqual([
      { action: 'requestReview', off: null },
      { action: 'activate', off: 'void' },
      { action: 'schedule', off: 'void' },
      { action: 'abandon', off: null },
    ])
  })

  it('cancels the time it waits for', () => {
    const scheduled = { id: 'job_1', runAt: '2026-12-13T09:00:00.000Z' }
    expect(actionsOf(read({ approval: approval('valid'), scheduled }), ANOTHER_WAY)).toContainEqual(
      {
        action: 'cancelSchedule',
        off: 'signIn',
      },
    )
  })

  it('brings a ChangeSet with a stale entry up to date, first, with content:write', () => {
    const stale = { items: [ITEM, { ...ITEM, stale: true }] }
    expect(actionsOf(read(stale), AUTHOR)).toEqual([
      { action: 'rebase', off: null },
      { action: 'requestReview', off: null },
      { action: 'abandon', off: null },
    ])
    expect(actionsOf(read(stale), { ...OWNER, scopes: ['content:read'] })[0]).toEqual({
      action: 'rebase',
      off: 'scope',
    })
  })

  it('does nothing with a ChangeSet that is no longer open', () => {
    expect(actionsOf(read({ changeset: { ...OPEN, status: 'activated' } }), OWNER)).toEqual([])
  })
})

describe('the time a ChangeSet goes live at', () => {
  it('is the instant of the minute the person picked, in their own time zone', () => {
    expect(scheduledInstant('2026-12-13T09:30')).toBe(new Date(2026, 11, 13, 9, 30).toISOString())
    expect(scheduledInstant('')).toBeNull()
    expect(scheduledInstant('tomorrow')).toBeNull()
    expect(scheduledInstant('2026-12-13')).toBeNull()
  })
})

describe('going back to a release', () => {
  const releases = [{ id: 'rel_c' }, { id: 'rel_b' }, { id: 'rel_a' }]

  it('undoes the releases newer than it', () => {
    expect(undoneBy(releases, 'rel_a')).toEqual([{ id: 'rel_c' }, { id: 'rel_b' }])
    expect(undoneBy(releases, 'rel_c')).toEqual([])
    expect(undoneBy(releases, 'rel_x')).toEqual([])
  })
})

describe('a change of a release', () => {
  const entry = { collection: 'blog', locale: 'en', slugPath: 'news/summer', title: 'Summer' }
  const change = {
    subject: 'entry' as const,
    id: 'ent_1',
    entryId: 'ent_1',
    path: 'news/summer',
    entry,
  }

  it('names an entry by its title and where it is now, or by its slugs without a title', () => {
    expect(changeText(change)).toEqual({
      key: 'entry',
      name: 'Summer',
      at: 'blog/en/news/summer',
    })
    expect(changeText({ ...change, entry: { ...entry, title: null } }).name).toBe('news/summer')
  })

  it('names an entry deleted for ever by the last slugs the site knew', () => {
    expect(changeText({ ...change, path: 'old/summer', entry: null })).toEqual({
      key: 'gone',
      name: 'old/summer',
      at: '',
    })
  })

  it('names a redirect by its old path and the entry it points to', () => {
    expect(changeText({ ...change, subject: 'redirect', id: 'rdr_1', path: 'summer' })).toEqual({
      key: 'redirect',
      name: 'summer',
      at: 'Summer',
    })
  })
})

describe('the changes of the versions of the content a ChangeSet holds', () => {
  const stable = { collection: 'docs', contentVersion: '3.x', alias: 'stable', was: '2.x' }
  const deprecated = {
    collection: 'docs',
    contentVersion: '2.x',
    field: 'maintenance' as const,
    value: 'deprecated',
    was: 'supported',
  }

  it('says where an alias moves, and which state of a version changes, in each language', () => {
    expect([stable, deprecated].map((change) => versionChangeText(change, en.changesets))).toEqual([
      'docs: stable moves from 2.x to 3.x',
      'docs 2.x: maintenance from supported to deprecated',
    ])
    expect([stable, deprecated].map((change) => versionChangeText(change, es.changesets))).toEqual([
      'docs: stable pasa de 2.x a 3.x',
      'docs 2.x: mantenimiento de supported a deprecated',
    ])
  })

  it('says an alias goes, and shows a derived indexing as a dash', () => {
    expect(
      versionChangeText(
        { collection: 'docs', contentVersion: null, alias: 'next', was: '4.x' },
        en.changesets,
      ),
    ).toBe('docs: the alias next goes, which names 4.x now')
    expect(
      versionChangeText(
        {
          collection: 'docs',
          contentVersion: '1.x',
          field: 'indexing',
          value: null,
          was: 'noindex',
        },
        en.changesets,
      ),
    ).toBe('docs 1.x: indexing from noindex to —')
  })
})

describe('the menus a ChangeSet changes', () => {
  const created = {
    name: 'main',
    change: 'created' as const,
    revision: 1,
    liveRevision: null,
    stale: false,
  }
  const changed = {
    name: 'footer',
    change: 'changed' as const,
    revision: 4,
    liveRevision: 3,
    stale: false,
  }
  const deleted = {
    name: 'docs',
    change: 'deleted' as const,
    revision: null,
    liveRevision: 2,
    stale: true,
  }

  it('says which menu it creates, changes or deletes, at the revision it holds, in each language', () => {
    expect(
      [created, changed, deleted].map((change) => menuChangeText(change, en.changesets)),
    ).toEqual([
      'The menu main: new, at revision 1',
      'The menu footer: changed, at revision 4',
      'The menu docs: deleted',
    ])
    expect(
      [created, changed, deleted].map((change) => menuChangeText(change, es.changesets)),
    ).toEqual([
      'El menú main: nuevo, en la revisión 1',
      'El menú footer: cambia, en la revisión 4',
      'El menú docs: se elimina',
    ])
  })
})

describe('the block types, recipes and layouts a ChangeSet changes', () => {
  const change = (name: string, revision: number | null, value: unknown) => ({
    name,
    change: revision === null ? ('deleted' as const) : ('created' as const),
    revision,
    liveRevision: revision === null ? 2 : null,
    stale: false,
    valueBytes: value === null ? null : 12,
    valueHash: value === null ? null : 'a'.repeat(64),
    wasBytes: revision === null ? 14 : null,
    wasHash: revision === null ? 'b'.repeat(64) : null,
  })

  it('lists each of them with its kind, block types first, and says what it does in each language', () => {
    const listed = definitionList({
      outcome: 'ok',
      recipes: [change('card', 1, 'card')],
      layouts: [change('blog', null, null)],
      blocks: [change('offer', 3, 'offer')],
    })

    expect(listed.map(({ kind, name }) => [kind, name])).toEqual([
      ['blocks', 'offer'],
      ['recipes', 'card'],
      ['layouts', 'blog'],
    ])
    expect(listed.map((one) => definitionChangeText(one, en.changesets))).toEqual([
      'The block type offer: new, at revision 3',
      'The recipe card: new, at revision 1',
      'The layout of blog: deleted',
    ])
    expect(listed.map((one) => definitionChangeText(one, es.changesets))).toEqual([
      'El tipo de bloque offer: nuevo, en la revisión 3',
      'La receta card: nuevo, en la revisión 1',
      'El diseño de blog: se elimina',
    ])
    expect(definitionSource({ revision: 3, props: {} })).toBe(
      '{\n  "revision": 3,\n  "props": {}\n}',
    )
  })
})

describe('what a ChangeSet shows as it moves while it is open', () => {
  const DIGEST = 'd'.repeat(64)
  const at = (generation: number, hash: string, digest = DIGEST) => ({
    changeset: { ...OPEN, generation },
    hash,
    digest,
  })
  const item = (id: string) => ({ ...ITEM, entry: { ...ITEM.entry, id } })
  const OLD = 'b'.repeat(64)

  it('keys what it reads by the ChangeSet, its generation, its hash and its digest, and each definition by its kind and name too', () => {
    expect([
      readKey(at(3, HASH)),
      readKey({ changeset: OPEN, hash: HASH }),
      readKey(null),
      definitionKey(`${OPEN.id}:3:${HASH}:${DIGEST}`, { kind: 'recipes', name: 'card' }),
    ]).toEqual([
      `${OPEN.id}:3:${HASH}:${DIGEST}`,
      null,
      null,
      `${OPEN.id}:3:${HASH}:${DIGEST}:recipes:card`,
    ])
  })

  it('starts its pages again once what the site publishes moves under the same generation and hash', () => {
    const loaded = withPage(
      pagesOf(null, { ...at(3, HASH), nextCursor: '3.aaaa.50' }),
      { at: `${OPEN.id}:3:${HASH}:${DIGEST}`, cursor: '3.aaaa.50' },
      { ...at(3, HASH), items: [item('ent_b')], nextCursor: null },
    )
    const moved = pagesOf(loaded, { ...at(3, HASH, OLD), nextCursor: '3.aaaa.50' })

    expect([
      everyItemRead(pagedItems([item('ent_a')], loaded), loaded, 2),
      moved,
      everyItemRead(pagedItems([item('ent_a')], moved), moved, 2),
    ]).toEqual([true, { at: `${OPEN.id}:3:${HASH}:${OLD}`, cursor: '3.aaaa.50', more: [] }, false])
  })

  it('keeps the settlement of an entry on a later page while the digest moves, but no part whose conflict changed', () => {
    const title = { kind: 'field' as const, field: 'title', base: 'A', ours: 'B', theirs: 'C' }
    const section = {
      kind: 'section' as const,
      id: 'sec_1',
      base: 'Uno\n',
      ours: 'Dos\n',
      theirs: 'Tres\n',
    }
    const moved = { ...section, theirs: 'Cuatro\n' }
    const key = settlementKey(OPEN.id, 'ent_b', false)
    const first = `${OPEN.id}:3:${HASH}:${DIGEST}`
    const loaded = withPage(
      pagesOf(null, { ...at(3, HASH), nextCursor: '3.aaaa.50' }),
      { at: first, cursor: '3.aaaa.50' },
      { ...at(3, HASH), items: [item('ent_b')], nextCursor: null },
    )
    picked(key, title, 'theirs')
    picked(key, section, 'edit', 'Mía\n')
    const reset = pagesOf(loaded, { ...at(3, HASH, OLD), nextCursor: '3.aaaa.50' })
    const again = withPage(
      reset,
      { at: reset.at, cursor: '3.aaaa.50' },
      { ...at(3, HASH, OLD), items: [item('ent_b')], nextCursor: null },
    )
    const ids = (pages: typeof loaded) =>
      pagedItems([item('ent_a')], pages).map((one) => one.entry.id)
    const shown = [
      ids(loaded),
      ids(reset),
      ids(again),
      keptPicks(heldFor(key), [title, section]),
      keptPicks(heldFor(key), [title, moved]),
      keptPicks(heldFor(settlementKey(OPEN.id, 'ent_b', true)), [title]),
    ]
    forget(key)

    expect([...shown, keptPicks(heldFor(key), [title, section])]).toEqual([
      ['ent_a', 'ent_b'],
      ['ent_a'],
      ['ent_a', 'ent_b'],
      {
        picks: { 'field:title': 'theirs', 'section:sec_1': 'edit' },
        texts: { 'section:sec_1': 'Mía\n' },
      },
      { picks: { 'field:title': 'theirs' }, texts: {} },
      { picks: {}, texts: {} },
      { picks: {}, texts: {} },
    ])
  })

  it("starts an edit from the ChangeSet's side and keeps what was written through other picks, until the conflict changes", () => {
    const section = {
      kind: 'section' as const,
      id: 'sec_2',
      base: 'Uno\n',
      ours: 'Dos\n',
      theirs: 'Tres\n',
    }
    const moved = { ...section, ours: 'Cinco\n' }
    const key = settlementKey(OPEN.id, 'ent_c', false)
    const texts = (conflict: typeof section) => keptPicks(heldFor(key), [conflict]).texts

    picked(key, section, 'edit')
    const started = texts(section)
    picked(key, section, 'edit', 'Mía\n')
    picked(key, section, 'theirs')
    picked(key, section, 'edit')
    const kept = texts(section)
    picked(key, moved, 'edit')
    const fresh = texts(moved)
    forget(key)

    expect([started, kept, fresh]).toEqual([
      { 'section:sec_2': 'Dos\n' },
      { 'section:sec_2': 'Mía\n' },
      { 'section:sec_2': 'Cinco\n' },
    ])
  })

  it('shows an entry whole only from an answer at the read it is shown in', () => {
    const answer = { ...at(3, HASH), items: [item('ent_a')] }

    expect([
      itemAt(answer, `${OPEN.id}:3:${HASH}:${DIGEST}`)?.entry.id,
      itemAt(answer, `${OPEN.id}:3:${HASH}:${OLD}`),
      itemAt({ ...answer, digest: undefined }, `${OPEN.id}:3:${HASH}:${DIGEST}`),
      itemAt(undefined, `${OPEN.id}:3:${HASH}:${DIGEST}`),
    ]).toEqual(['ent_a', null, null, null])
  })

  it('starts its pages from a read it already had, and keeps the pages it loaded while the read is the same', () => {
    const cached = pagesOf(null, { ...at(3, HASH), nextCursor: '3.aaaa.50' })
    const loaded = withPage(
      cached,
      { at: cached.at, cursor: '3.aaaa.50' },
      { ...at(3, HASH), items: [item('ent_b')], nextCursor: null },
    )

    expect(cached).toEqual({
      at: `${OPEN.id}:3:${HASH}:${DIGEST}`,
      cursor: '3.aaaa.50',
      more: [],
    })
    expect(pagesOf(loaded, { ...at(3, HASH), nextCursor: '3.aaaa.50' })).toBe(loaded)
    expect(pagesOf(loaded, { ...at(4, OLD), nextCursor: null })).toEqual({
      at: `${OPEN.id}:4:${OLD}:${DIGEST}`,
      cursor: null,
      more: [],
    })
  })

  it('drops a page that arrives for another read, another cursor or another generation', () => {
    const now = pagesOf(null, { ...at(4, HASH), nextCursor: '4.aaaa.50' })
    const page = { ...at(4, HASH), items: [item('ent_b')], nextCursor: null }

    expect([
      withPage(now, { at: `${OPEN.id}:3:${OLD}:${DIGEST}`, cursor: '4.aaaa.50' }, page),
      withPage(now, { at: now.at, cursor: '4.aaaa.100' }, page),
      withPage(now, { at: now.at, cursor: '4.aaaa.50' }, { ...page, ...at(3, OLD) }),
      withPage(now, { at: now.at, cursor: '4.aaaa.50' }, page).more.map((one) => one.entry.id),
    ]).toEqual([now, now, now, ['ent_b']])
  })

  it('counts each entry once, and is read whole only once no page is left and every entry is on it', () => {
    const pages = {
      at: `${OPEN.id}:3:${HASH}`,
      cursor: null,
      more: [item('ent_a'), item('ent_b')],
    }
    const items = pagedItems([item('ent_a')], pages)

    expect(items.map((one) => one.entry.id)).toEqual(['ent_a', 'ent_b'])
    expect([
      everyItemRead(items, pages, 2),
      everyItemRead(items, pages, 3),
      everyItemRead(items, { ...pages, cursor: '3.aaaa.50' }, 2),
    ]).toEqual([true, false, false])
  })
})

describe('layoutWarningText', () => {
  const answer = {
    layoutWarnings: [
      {
        entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
        collection: 'docs',
        contentVersion: '2.x',
        recipe: 'landing',
        field: 'cover',
      },
      { entry: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VX', collection: 'pages', recipe: 'gone', field: null },
    ],
    layoutWarningsTruncated: true as const,
  }
  const nameOf = (id: string) => (id.endsWith('VW') ? 'Guide' : 'Home')

  it('says how many entries keep a broken layout, and names each, in English and Spanish', () => {
    expect([
      layoutWarningText(answer, en.changesets, nameOf),
      layoutWarningText(answer, es.changesets, nameOf),
      layoutWarningText({}, en.changesets, nameOf),
    ]).toEqual([
      {
        title:
          'More than 2 published entries keep a layout that was already broken: readers get the default recipe, or none',
        description:
          'Guide (2.x) names landing, which binds cover, no field of its collection. Home names gone, which the site does not have.',
      },
      {
        title:
          'Más de 2 entradas publicadas conservan un diseño que ya estaba roto: los lectores reciben la receta por defecto, o ninguna',
        description:
          'Guide (2.x) nombra landing, que enlaza cover, que no es campo de su colección. Home nombra gone, que el sitio no tiene.',
      },
      null,
    ])
  })
})
