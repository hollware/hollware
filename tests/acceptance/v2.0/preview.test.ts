import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { contentFixture } from '../../fixtures/content.ts'
import {
  createReactRouterHarness,
  REACT_ROUTER_WORKER,
} from '../../../apps/playground/test/harness/workers.ts'
import {
  agentWith,
  migrate,
  publishNew,
  seedOwnerToken,
  type Agent,
} from '../v0.1/support/harness.ts'
import { entryNamed, expectOutcome, field } from './support/site.ts'

const server = createReactRouterHarness()
const ORIGIN = 'https://demo.hollware.com'
const PAGES = ['/blog/from-draft-to-published', '/blog/edge-caching-basics']
const CHANGED = 'Seen in the preview of a ChangeSet only.'
const SESSION = /^__Host-hollware-changeset=(hw_pvs_[^;]+);/
let agent: Agent

function page(path: string, cookie?: string) {
  return server
    .getWorker(REACT_ROUTER_WORKER)
    .fetch(`${ORIGIN}${path}`, cookie === undefined ? {} : { headers: { cookie } })
}

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  agent = agentWith(server, await seedOwnerToken(server))
  for (const slug of ['from-draft-to-published', 'edge-caching-basics']) {
    await publishNew(agent, {
      locale: 'en',
      slug,
      markdown: contentFixture(`blog/en/${slug}.md`),
    })
  }
})

afterAll(async () => {
  await server.close()
})

describe('AC-2.0-8: the preview shows the whole site as the ChangeSet makes it, to whoever opened its link, and to nobody else', () => {
  it('shows every page the ChangeSet changes in the browser that opened the link once, and none to a public visit', async () => {
    const opened = await agent.call('create_changeset', { title: 'Preview acceptance' })
    const changeset = field(opened.output, 'changeset', 'id')
    for (const slug of ['from-draft-to-published', 'edge-caching-basics']) {
      const entry = await entryNamed(agent, 'blog', 'en', slug, String(changeset))
      expectOutcome(
        await agent.call('update_draft', {
          ...entry,
          markdown: `${contentFixture(`blog/en/${slug}.md`)}\n${CHANGED}\n`,
          changeset,
        }),
        'saved',
      )
    }
    const link = new URL(
      String(
        (await agent.call('preview_changeset', { id: changeset, path: PAGES[0] })).output['url'],
      ),
    )
    const open = () =>
      server.getWorker(REACT_ROUTER_WORKER).fetch(`${ORIGIN}${link.pathname}${link.search}`, {
        method: 'POST',
        headers: { origin: ORIGIN },
        redirect: 'manual',
      })

    const first = await open()
    const again = await open()
    const [, session = ''] = SESSION.exec(first.headers.get('set-cookie') ?? '') ?? []
    const previewed = []
    const visited = []
    for (const path of PAGES) {
      const shown = await page(path, `__Host-hollware-changeset=${session}`)
      previewed.push([shown.headers.get('cache-control'), (await shown.text()).includes(CHANGED)])
      visited.push((await (await page(path)).text()).includes(CHANGED))
    }
    const forged = await page(PAGES[0] ?? '/', `__Host-hollware-changeset=${session}x`)

    expect([first.status, again.status]).toEqual([303, 403])
    expect(previewed).toEqual([
      ['private, no-store', true],
      ['private, no-store', true],
    ])
    expect(visited).toEqual([false, false])
    expect((await forged.text()).includes(CHANGED)).toBe(false)
  })
})
