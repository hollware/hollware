import { createHash } from 'node:crypto'
import type { TestHarness } from 'wrangler'

import { PROFILES, type Provision } from '../../../../scripts/eval-mcp.ts'
import { mcpOver, type Fetcher } from '../../../../scripts/eval-mcp/mcp.ts'
import { CONTENT_FIXTURES } from '../../../fixtures/content.ts'
import {
  agentWith,
  createPlaygroundHarness,
  HOLLWARE_URL,
  seedOwnerToken,
} from '../../v0.1/support/harness.ts'
import {
  expectOutcome,
  field,
  HELP,
  openSite,
  publishCorpus,
  seenOf,
  type Site,
} from '../../v2.0/support/site.ts'

export { HOLLWARE_URL } from '../../v0.1/support/harness.ts'

export const MAIN = [
  { depth: 0, label: { es: 'Blog', en: 'Blog' }, link: { path: '/blog/' } },
  { depth: 0, label: { es: 'Ayuda', en: 'Help' }, link: { path: '/ayuda/cuenta/' } },
]

export const OFFER = {
  props: {
    type: 'object',
    properties: { plan: { type: 'string' }, cost: { type: 'number' } },
    required: ['plan'],
    additionalProperties: false,
  },
  slots: { default: { markdown: true } },
  allowedIn: { collections: ['blog'], topLevel: true },
}

export const PLAIN = [
  { depth: 0, kind: 'stack' },
  { depth: 1, kind: 'slot', bind: { body: true } },
]

export const CORPUS = createHash('sha256')
  .update(JSON.stringify({ content: CONTENT_FIXTURES, help: HELP, MAIN, OFFER, PLAIN }))
  .digest('hex')
  .slice(0, 12)

const SCOPES = ['content:read', 'content:write', 'content:publish', 'schema:admin']

export async function openEvalSite(server: TestHarness): Promise<Site> {
  const site = await openSite(server)
  const opened = await site.agent.call('create_changeset', { title: 'What the evaluation edits' })
  const changeset = String(field(opened.output, 'changeset', 'id'))
  expectOutcome(
    await site.agent.call('set_menu', { changeset, name: 'main', revision: 0, items: MAIN }),
    'recorded',
  )
  expectOutcome(
    await site.agent.call('set_block_type', { changeset, name: 'offer', revision: 0, ...OFFER }),
    'recorded',
  )
  expectOutcome(
    await site.agent.call('set_recipe', { changeset, name: 'plain', revision: 0, nodes: PLAIN }),
    'recorded',
  )
  const asked = expectOutcome(
    await site.agent.call('request_review', { changeset }),
    'pending_review',
  )
  const seen = await seenOf(site.agent, changeset)
  const approved = await site.person.call('approve_review', {
    id: field(asked.output, 'changesetReview', 'id'),
    seen,
  })
  if (approved['outcome'] !== 'approved') throw new Error(JSON.stringify(approved))
  const activated = await site.person.call('activate_changeset', {
    id: changeset,
    generation: seen['generation'],
  })
  if (activated['outcome'] !== 'activated') throw new Error(JSON.stringify(activated))
  return site
}

export async function evalSites(server: TestHarness): Promise<Provision> {
  await openEvalSite(server)
  const owner = agentWith(server, await seedOwnerToken(server, [...SCOPES, 'site:owner']))
  const definition = field((await owner.call('get_structure', {})).output, 'definition')
  const fetcher: Fetcher = (url, init) => server.fetch(url, init)
  let made = 0
  return async (trial) => {
    made += 1
    const key = `eval-${made}`
    expectOutcome(
      await owner.call('create_site', { key, definition, idempotencyKey: key }),
      'created',
    )
    const token = await seedOwnerToken(server, SCOPES, key)
    await publishCorpus(agentWith(server, token))
    return {
      mcp: mcpOver(fetcher, `${HOLLWARE_URL}${PROFILES[trial.profile]}`, token),
      reader: mcpOver(
        fetcher,
        `${HOLLWARE_URL}${PROFILES.full}`,
        await seedOwnerToken(server, SCOPES, key),
      ),
    }
  }
}

export async function listingsOf(server: TestHarness) {
  const token = await seedOwnerToken(server, [...SCOPES, 'site:owner'])
  const listing = (profile: keyof typeof PROFILES) =>
    mcpOver(
      (url, init) => server.fetch(url, init),
      `${HOLLWARE_URL}${PROFILES[profile]}`,
      token,
    ).list()
  return { full: await listing('full'), editorial: await listing('editorial') }
}

export async function bootEvalSites() {
  const server = createPlaygroundHarness()
  return { server, provision: await evalSites(server), listings: () => listingsOf(server) }
}
