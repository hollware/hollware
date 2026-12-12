import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { createPlaygroundHarness } from '../v0.1/support/harness.ts'
import {
  cron,
  entryNamed,
  expectOutcome,
  field,
  openSite,
  seenOf,
  type Site,
  type Store,
} from './support/site.ts'

const rows = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const page = (title: string, words: string) => `---\ntitle: ${title}\n---\n\n${words}\n`

for (const store of ['d1', 'site'] as const satisfies readonly Store[]) {
  describe(`AC-2.0-17: the purge and the backup of a site with ChangeSets (${store})`, () => {
    const server = createPlaygroundHarness()
    let site: Site

    beforeAll(async () => {
      site = await openSite(server, store)
    })

    afterAll(async () => {
      await server.close()
    })

    const opened = async (title: string) =>
      String(
        field((await site.agent.call('create_changeset', { title })).output, 'changeset', 'id'),
      )

    const edit = async (changeset: string, slug: string, words: string) => {
      const entry = await entryNamed(site.agent, 'help', 'es', slug, changeset)
      expectOutcome(
        await site.agent.call('update_draft', {
          ...entry,
          changeset,
          markdown: page(slug, words),
        }),
        'saved',
      )
    }

    const born = async (changeset: string, slug: string) =>
      expectOutcome(
        await site.agent.call('create_draft', {
          collection: 'help',
          locale: 'es',
          slug,
          markdown: page(slug, 'Nacida en un ChangeSet.'),
          changeset,
        }),
        'saved',
      )

    const approve = async (changeset: string) => {
      const asked = await site.agent.call('request_review', { changeset })
      await site.person.call('approve_review', {
        id: field(asked.output, 'changesetReview', 'id'),
        seen: await seenOf(site.agent, changeset),
      })
      return field(
        (await site.agent.call('get_changeset', { id: changeset })).output,
        'changeset',
        'generation',
      )
    }

    it('purges an entry from every ChangeSet it was in, and backs up only the editorial site and the open ChangeSets', async () => {
      const activated = await opened('Activated')
      await edit(activated, 'cuenta', 'Activada.')
      await born(activated, 'activada')
      const live = await site.person.call('activate_changeset', {
        id: activated,
        generation: await approve(activated),
      })
      const abandoned = await opened('Abandoned')
      await edit(abandoned, 'cuenta', 'Abandonada.')
      await born(abandoned, 'abandonada')
      await site.agent.call('abandon_changeset', { id: abandoned })
      const open = await opened('Open')
      await edit(open, 'cuenta', 'Abierta.')
      await edit(open, 'facturacion', 'Abierta.')
      await born(open, 'abierta')
      await approve(open)
      const cuenta = await entryNamed(site.agent, 'help', 'es', 'cuenta')
      await site.agent.call('unpublish', { id: cuenta.id })
      expectOutcome(
        await site.agent.call('delete_entry', {
          id: cuenta.id,
          version: (await entryNamed(site.agent, 'help', 'es', 'cuenta')).version,
        }),
        'trashed',
      )

      const purged = await site.person.post(`/v1/admin/entries/${cuenta.id}/purge`)
      const after = (await site.agent.call('get_changeset', { id: open })).output
      await cron(server, new Date('2030-01-01T03:00:00.000Z'))
      const backup = await site.person.get('/v1/backups/2030-01-01')

      expect(live['outcome']).toBe('activated')
      expect(purged).toEqual({ status: 200, outcome: 'purged' })
      expect(field(after, 'approval', 'status')).not.toBe('valid')
      expect(rows(field(after, 'items')).map((item) => field(item, 'entry', 'slug'))).toEqual([
        'abierta',
        'facturacion',
      ])
      expect(field(backup, 'status')).toBe(200)
      expect(
        rows(field(backup, 'body', 'entries'))
          .filter((entry) => field(entry, 'collection') === 'help')
          .map((entry) => field(entry, 'slugPath')),
      ).toEqual(['activada', 'facturacion', 'facturacion/pagos', 'facturacion/pagos/reembolsos'])
      expect(
        rows(field(backup, 'body', 'changesets')).map((changeset) => [
          field(changeset, 'title'),
          rows(field(changeset, 'items')).map((item) => [
            field(item, 'slug'),
            field(item, 'born'),
            String(field(item, 'markdown')).trim().split('\n').at(-1),
          ]),
        ]),
      ).toEqual([
        [
          'Open',
          [
            ['abierta', true, 'Nacida en un ChangeSet.'],
            ['facturacion', false, 'Abierta.'],
          ],
        ],
      ])
    })
  })
}
