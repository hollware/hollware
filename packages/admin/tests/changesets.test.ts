import { describe, expect, it } from 'vite-plus/test'
import {
  actionsOf,
  changeText,
  resolutionsOf,
  scheduledInstant,
  undoneBy,
  type ChangesetRead,
} from '../app/lib/changesets.ts'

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

describe('settling a stale entry whole', () => {
  const conflicts = [
    { kind: 'field' as const, field: 'title', base: 'A', ours: 'B', theirs: 'C' },
    { kind: 'section' as const, id: 'sec_1', base: 'a', ours: 'b', theirs: 'c' },
    { kind: 'order' as const, base: [], ours: [], theirs: [] },
    { kind: 'place' as const },
    { kind: 'dependency' as const, id: 'link:/a/', reason: 'moved' as const },
  ]

  it('takes every unit from one side, and keeps every link or reference as it is', () => {
    expect(resolutionsOf(conflicts, 'theirs')).toEqual([
      { kind: 'field', field: 'title', take: 'theirs' },
      { kind: 'section', id: 'sec_1', take: 'theirs' },
      { kind: 'order', take: 'theirs' },
      { kind: 'place', take: 'theirs' },
      { kind: 'dependency', id: 'link:/a/', take: 'ours' },
    ])
    expect(resolutionsOf(conflicts.slice(0, 1), 'ours')).toEqual([
      { kind: 'field', field: 'title', take: 'ours' },
    ])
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
