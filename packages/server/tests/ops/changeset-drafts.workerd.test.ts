import { catalogRule } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { agent, blogFrontmatter, blogPost, warmUpComark } from './support.ts'
import { newWorld, type World } from './world.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const post = (title: string, body = 'Text.') =>
  `${blogFrontmatter({ title, translationGroup: title.toLowerCase().replace(/ /g, '-') })}\n${body}\n`

async function opened(world: World): Promise<string> {
  const answer = await world.agent.createChangeset({ title: 'Summer campaign' })
  return answer.changeset.id
}

const linkErrors = (
  verdict: { errors: readonly { contract: string; message: string }[] } | undefined,
) =>
  (verdict?.errors ?? [])
    .filter((error) => error.contract === 'internal-links-resolve')
    .map((error) => error.message)

describe('a draft in a ChangeSet', () => {
  it('is born there, read and revised there, and the site never sees it', async () => {
    const world = await newWorld(env.DB, 'changeset-born')
    const changeset = await opened(world)

    const created = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'summer',
      markdown: post('Summer'),
      changeset,
    })
    const id = created.entry?.id ?? ''
    const revised = await world.agent.updateDraft({
      id,
      version: 1,
      markdown: post('Summer', 'Warmer text.'),
      changeset,
    })
    const stale = await world.agent.updateDraft({
      id,
      version: 1,
      markdown: post('Summer', 'Late text.'),
      changeset,
    })
    const there = await world.agent.getEntry({
      collection: 'blog',
      locale: 'en',
      slug: 'summer',
      changeset,
    })
    const read = await world.agent.getChangeset({ id: changeset })

    expect([created.outcome, created.entry?.version]).toEqual(['saved', 1])
    expect([revised.outcome, revised.entry?.version]).toEqual(['saved', 2])
    expect(stale).toEqual({
      outcome: 'conflict',
      conflict: { currentVersion: 2, headRevision: there.entry?.revision },
    })
    expect([there.outcome, there.entry?.version, there.entry?.markdown]).toEqual([
      'ok',
      2,
      post('Summer', 'Warmer text.'),
    ])
    expect(read.items?.map((item) => [item.entry.slug, item.entry.version, item.born])).toEqual([
      ['summer', 2, true],
    ])
    expect(read.items?.[0]?.revision).toBe(there.entry?.revision)
    expect(
      await world.agent.getEntry({ collection: 'blog', locale: 'en', slug: 'summer' }),
    ).toEqual({ outcome: 'not_found' })
    expect(await world.agent.updateDraft({ id, version: 2, markdown: post('Summer') })).toEqual({
      outcome: 'not_found',
    })
  })

  it('revises an entry of the site there, while the site keeps its own revisions and version', async () => {
    const world = await newWorld(env.DB, 'changeset-edit')
    const site = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'kept',
      markdown: post('Kept'),
    })
    const id = site.entry?.id ?? ''
    const changeset = await opened(world)

    const there = await world.agent.updateDraft({
      id,
      version: 1,
      markdown: post('Kept', 'Changed in the ChangeSet.'),
      changeset,
    })
    const here = await world.agent.updateDraft({
      id,
      version: 1,
      markdown: post('Kept', 'Changed on the site.'),
    })
    const again = await world.agent.updateDraft({
      id,
      version: 2,
      markdown: post('Kept', 'Changed twice in the ChangeSet.'),
      changeset,
    })
    const read = (extra: { changeset?: string }) =>
      world.agent.getEntry({ collection: 'blog', locale: 'en', slug: 'kept', ...extra })
    const history = await world.agent.listRevisions({ id })

    expect([there.outcome, there.entry?.version]).toEqual(['saved', 2])
    expect([here.outcome, here.entry?.version]).toEqual(['saved', 2])
    expect([again.outcome, again.entry?.version]).toEqual(['saved', 3])
    expect((await read({})).entry?.markdown).toBe(post('Kept', 'Changed on the site.'))
    expect((await read({ changeset })).entry?.markdown).toBe(
      post('Kept', 'Changed twice in the ChangeSet.'),
    )
    expect(history.revisions?.length).toBe(2)
    expect(
      (await world.agent.getChangeset({ id: changeset })).items?.map((item) => item.born),
    ).toEqual([false])
  })

  it('checks its contracts on the site as the ChangeSet has it: a link to an entry born there resolves only there', async () => {
    const world = await newWorld(env.DB, 'changeset-graph')
    const changeset = await opened(world)
    await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'summer',
      markdown: post('Summer'),
      changeset,
    })
    const promo = { collection: 'blog', locale: 'en', slug: 'promo' }

    const kept = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'kept',
      markdown: post('Kept'),
    })
    await world.agent.updateDraft({
      id: kept.entry?.id ?? '',
      version: 1,
      markdown: post('Kept', 'Ready to go live.'),
      changeset,
    })
    const both = {
      ...promo,
      markdown: post('Promo', 'Read [summer](/en/blog/summer/) and [kept](/en/blog/kept/).'),
    }

    const inside = await world.agent.validate({ ...both, changeset })
    const outside = await world.agent.validate(both)
    const other = await world.agent.validate({ ...both, changeset: await opened(world) })

    const taken = await world.agent.validate({
      ...promo,
      slug: 'summer',
      markdown: post('Summer'),
      changeset,
    })

    expect(taken.verdict.errors.map((error) => error.contract)).toEqual(['unique-slug'])
    expect(linkErrors(inside.verdict)).toEqual([])
    expect(linkErrors(outside.verdict)).toEqual([
      'The link "/en/blog/summer/" points at the entry blog/en/summer, which does not exist.',
      'The link "/en/blog/kept/" points at the entry blog/en/kept, which is not published yet (draft).',
    ])
    expect(linkErrors(other.verdict)).toEqual(linkErrors(outside.verdict))
  })

  it('refuses a slug the site or the ChangeSet holds, a parent, and a ChangeSet that is not open', async () => {
    const world = await newWorld(env.DB, 'changeset-refusals')
    await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'held',
      markdown: blogPost({ translationGroup: 'held' }),
    })
    const elsewhere = await opened(world)
    await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'fresh',
      markdown: post('Elsewhere'),
      changeset: elsewhere,
    })
    const changeset = await opened(world)
    const draft = (slug: string, extra: { parent?: string; changeset?: string } = {}) =>
      world.agent.createDraft({
        collection: 'blog',
        locale: 'en',
        slug,
        markdown: post(`Post ${slug}`),
        changeset,
        ...extra,
      })
    const fresh = (await draft('fresh')).entry?.id

    const bySite = await draft('held')
    const byChangeset = await draft('fresh')
    await world.agent.abandonChangeset({ id: changeset })

    const holders = [bySite, byChangeset].map((answer) => [
      answer.outcome,
      answer.verdict?.errors.map((error) => error.contract),
    ])

    expect(holders).toEqual([
      ['refused', ['unique-slug']],
      ['refused', ['unique-slug']],
    ])
    expect(byChangeset.verdict?.errors[0]?.params).toEqual({ holder: fresh })
    await expect(draft('nested', { parent: 'held' })).rejects.toThrow(
      'A draft created in a ChangeSet goes at the root of its collection.',
    )
    await expect(draft('late')).rejects.toThrow(
      `The ChangeSet ${changeset} is not open in this site.`,
    )
    await expect(
      world.agent.validate({
        collection: 'blog',
        locale: 'en',
        slug: 'late',
        markdown: post('Late'),
        changeset,
      }),
    ).rejects.toThrow(`The ChangeSet ${changeset} is not open in this site.`)
  })

  it('reads the entry born in it before one the site made later with the same slug', async () => {
    const world = await newWorld(env.DB, 'changeset-first')
    const changeset = await opened(world)
    await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'summer',
      markdown: post('Summer', 'Born in the ChangeSet.'),
      changeset,
    })
    const site = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'summer',
      markdown: post('Summer', 'Made on the site.'),
    })
    const read = (extra: { changeset?: string }) =>
      world.agent.getEntry({ collection: 'blog', locale: 'en', slug: 'summer', ...extra })

    expect(site.outcome).toBe('saved')
    expect((await read({ changeset })).entry?.markdown).toBe(
      post('Summer', 'Born in the ChangeSet.'),
    )
    expect((await read({})).entry?.markdown).toBe(post('Summer', 'Made on the site.'))
  })

  it('writes nothing when the ChangeSet closed or the entry left after it was read', async () => {
    const world = await newWorld(env.DB, 'changeset-race')
    const changeset = await opened(world)
    const kept = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'kept',
      markdown: post('Kept'),
    })
    const id = kept.entry?.id ?? ''
    const other = await world.agent.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'other',
      markdown: post('Other'),
    })
    const read = await world.store.findChangeset(world.tenant.key, changeset)
    const seen = await world.store.findEntryByIdIn(world.tenant.key, changeset, id)
    const stale = agent(
      world.context(
        {},
        {
          ...world.store,
          findChangeset: async () => read,
          findEntryByIdIn: async () => seen,
        },
      ),
    )
    await world.agent.deleteEntry({ id, version: 1 })
    const gone = await stale.updateDraft({
      id,
      version: 1,
      markdown: post('Kept', 'Too late.'),
      changeset,
    })
    await world.agent.abandonChangeset({ id: changeset })

    const late = stale.createDraft({
      collection: 'blog',
      locale: 'en',
      slug: 'late',
      markdown: post('Late'),
      changeset,
    })
    const closed = agent(
      world.context({}, { ...world.store, findChangeset: async () => read }),
    ).updateDraft({
      id: other.entry?.id ?? '',
      version: 1,
      markdown: post('Kept', 'Too late.'),
      changeset,
    })

    expect(gone).toEqual({ outcome: 'not_found' })
    await expect(late).rejects.toThrow(`The ChangeSet ${changeset} is not open in this site.`)
    await expect(closed).rejects.toThrow(`The ChangeSet ${changeset} is not open in this site.`)
    expect((await world.agent.getChangeset({ id: changeset })).items).toEqual([])
  })

  it('saves its drafts with the verdict of the site as the ChangeSet has it', async () => {
    const world = await newWorld(env.DB, 'changeset-reference')
    const site = world.tenant.site
    const notes = site.collections.get('notes')
    const rule = catalogRule('reference')
    if (notes === undefined || rule === undefined) throw new Error('no notes, or no rule')
    const made = rule.make({ field: 'author', collection: 'notes', locale: 'en' }, 'error')
    const collections = new Map(site.collections)
    collections.set('notes', { ...notes, contracts: [...notes.contracts, made] })
    const writer = agent({ ...world.context(), site: { ...site, collections } })
    const note = (title: string, author?: string) =>
      `---\ntitle: ${title}\n${author === undefined ? '' : `author: ${author}\n`}---\n\n${title}.\n`
    const changeset = await opened(world)
    const older = await writer.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'older',
      markdown: note('Older'),
    })
    await writer.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'ada',
      markdown: note('Ada'),
      changeset,
    })
    const errorsOf = (answer: { verdict?: { errors: readonly { contract: string }[] } }) =>
      answer.verdict?.errors.map((error) => error.contract)

    const created = await writer.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'by-ada',
      markdown: note('By Ada', 'ada'),
      changeset,
    })
    const revised = await writer.updateDraft({
      id: older.entry?.id ?? '',
      version: 1,
      markdown: note('Older', 'ada'),
      changeset,
    })
    const outside = await writer.createDraft({
      collection: 'notes',
      locale: 'en',
      slug: 'by-ada',
      markdown: note('By Ada', 'ada'),
    })

    expect([errorsOf(created), errorsOf(revised), errorsOf(outside)]).toEqual([
      [],
      [],
      ['reference'],
    ])
  })
})
