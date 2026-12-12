import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

import { createReadCache, createRpc } from '../../src/rpc/index.ts'
import { handlers } from '../../src/ops/index.ts'
import type { CandidateView } from '../../src/ports.ts'
import { SITE, SITE_KEY, testClock } from '../http/support.ts'
import { seedSite } from '../support/sites.ts'
import { ALL_IN_D1 } from '../../src/site/content.ts'

const DRAFT = 'from-draft-to-published'

describe('the read cache of the published site', () => {
  it('keeps a previewed draft out of the read cache, so the published read stays not found', async () => {
    const seeded = await seedSite(env.DB, SITE_KEY)
    const draft = seeded.entries.find((entry) => entry.slug === DRAFT)
    if (draft === undefined) throw new Error(`no seeded entry ${DRAFT}`)
    const reads = {
      cache: createReadCache(),
      tag: () => Promise.resolve<string | undefined>('1.1'),
    }
    const rpcOf = (candidate?: () => Promise<CandidateView>) =>
      createRpc(
        {
          placement: ALL_IN_D1,
          sites: new Map([[SITE.key, SITE]]),
          handlers,
          clock: testClock(),
          log: () => {},
          reads,
        },
        { DB: env.DB },
        candidate,
      )

    const previewed = await rpcOf(() => Promise.resolve({ entry: draft.id })).getEntry(
      SITE_KEY,
      'blog',
      DRAFT,
      'en',
    )
    const published = await rpcOf().getEntry(SITE_KEY, 'blog', DRAFT, 'en')

    expect([previewed.outcome, previewed.entry?.id, published.outcome]).toEqual([
      'ok',
      draft.id,
      'not_found',
    ])
  })
})
