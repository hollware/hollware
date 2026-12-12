import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { contentFixture } from '../../fixtures/content.ts'
import { createPlaygroundHarness, SITE_KEY } from '../v0.1/support/harness.ts'
import {
  entryNamed,
  expectOutcome,
  field,
  openSite,
  seenOf,
  type Site,
  type Store,
} from './support/site.ts'

const regrouped = (locale: 'en' | 'es', slug: string, group: string) =>
  contentFixture(`blog/${locale}/${slug}.md`).replace(
    /^translationGroup: .*$/m,
    `translationGroup: ${group}`,
  )

for (const store of ['d1', 'site'] as const satisfies readonly Store[]) {
  describe(`AC-2.0-16: the translation group the site publishes is the published revision's (${store})`, () => {
    const server = createPlaygroundHarness()
    let site: Site

    beforeAll(async () => {
      site = await openSite(server, store)
    })

    afterAll(async () => {
      await server.close()
    })

    const groupOf = async (locale: string, slug: string) =>
      field(
        await (await site.rpc()).getEntry(SITE_KEY, 'blog', slug, locale),
        'entry',
        'translationGroup',
      )

    const translationsOf = async (group: string) =>
      field(await (await site.rpc()).getTranslations(SITE_KEY, 'blog', group), 'entries')

    it('keeps it while a draft names another group, and takes the group a ChangeSet puts live', async () => {
      const before = await site.published({ bookkeeping: false })
      const caching = await entryNamed(site.agent, 'blog', 'en', 'edge-caching-basics')
      expectOutcome(
        await site.agent.call('update_draft', {
          ...caching,
          markdown: regrouped('en', 'edge-caching-basics', 'renamed-in-a-draft'),
        }),
        'saved',
      )
      const whileDrafted = await site.published({ bookkeeping: false })

      const opened = await site.agent.call('create_changeset', { title: 'Regroup' })
      const id = String(field(opened.output, 'changeset', 'id'))
      for (const [locale, slug] of [
        ['en', 'one-deployment-many-sites'],
        ['es', 'un-despliegue-muchos-sitios'],
      ] as const) {
        const entry = await entryNamed(site.agent, 'blog', locale, slug, id)
        expectOutcome(
          await site.agent.call('update_draft', {
            ...entry,
            changeset: id,
            markdown: regrouped(locale, slug, 'isolation'),
          }),
          'saved',
        )
      }
      const asked = await site.agent.call('request_review', { changeset: id })
      await site.person.call('approve_review', {
        id: field(asked.output, 'changesetReview', 'id'),
        seen: await seenOf(site.agent, id),
      })
      const generation = field(
        (await site.agent.call('get_changeset', { id })).output,
        'changeset',
        'generation',
      )
      const activated = await site.person.call('activate_changeset', { id, generation })

      expect(whileDrafted).toBe(before)
      expect(await groupOf('en', 'edge-caching-basics')).toBe('edge-caching')
      expect(activated['outcome']).toBe('activated')
      expect([
        await groupOf('en', 'one-deployment-many-sites'),
        await groupOf('es', 'un-despliegue-muchos-sitios'),
      ]).toEqual(['isolation', 'isolation'])
      expect(await translationsOf('site-isolation')).toBeUndefined()
      expect(await translationsOf('isolation')).toMatchObject([
        { slug: 'one-deployment-many-sites' },
        { slug: 'un-despliegue-muchos-sitios' },
      ])
    })
  })
}
