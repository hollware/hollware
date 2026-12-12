import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { contentFixture } from '../../fixtures/content.ts'
import { createPlaygroundHarness } from '../v0.1/support/harness.ts'
import {
  cron,
  entryNamed,
  eventually,
  expectOutcome,
  field,
  moveToSiteStore,
  openSite,
  scheduledRuns,
  seenOf,
  type Site,
} from './support/site.ts'

const server = createPlaygroundHarness()
let site: Site

beforeAll(async () => {
  site = await openSite(server, 'd1')
})

afterAll(async () => {
  await server.close()
})

describe('AC-2.0-14: a site that moves to its SiteStore in the middle of a campaign keeps its ChangeSets', () => {
  it('keeps an approval valid and runs its scheduled activation in the SiteStore', async () => {
    const opened = await site.agent.call('create_changeset', { title: 'Moved halfway' })
    const id = String(field(opened.output, 'changeset', 'id'))
    const entry = await entryNamed(site.agent, 'blog', 'en', 'edge-caching-basics', id)
    expectOutcome(
      await site.agent.call('update_draft', {
        ...entry,
        changeset: id,
        markdown: `${contentFixture('blog/en/edge-caching-basics.md')}\nMoved with its site.\n`,
      }),
      'saved',
    )
    const asked = await site.agent.call('request_review', { changeset: id })
    const approved = await site.person.call('approve_review', {
      id: field(asked.output, 'changesetReview', 'id'),
      seen: await seenOf(site.agent, id),
    })
    const held = (await site.agent.call('get_changeset', { id })).output
    const scheduled = await site.person.call('activate_changeset', {
      id,
      generation: field(held, 'changeset', 'generation'),
      publishAt: new Date(Date.now() + 4000).toISOString(),
    })

    await moveToSiteStore(server)
    const moved = (await site.agent.call('get_changeset', { id })).output
    await new Promise((resolve) => setTimeout(resolve, 4100))
    await cron(server)
    const runs = await eventually(
      () => scheduledRuns(server, id),
      (rows) => rows.length > 0,
    )

    expect(approved['outcome']).toBe('approved')
    expect(scheduled['outcome']).toBe('scheduled')
    expect([field(moved, 'changeset', 'generation'), field(moved, 'hash')]).toEqual([
      field(held, 'changeset', 'generation'),
      field(held, 'hash'),
    ])
    expect(field(moved, 'approval', 'status')).toBe('valid')
    expect(runs).toEqual([['ok', null]])
    expect(
      field((await site.agent.call('get_changeset', { id })).output, 'changeset', 'status'),
    ).toBe('activated')
    expect(await site.published()).toContain('Moved with its site.')
  })
})
