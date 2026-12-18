import { describe, expect, it } from 'vite-plus/test'

import { en } from '../app/i18n/en.ts'
import { createApi } from '../app/lib/api.ts'
import type { Auth } from '../app/lib/auth.ts'
import {
  markUpToDate,
  sourceChanges,
  sourceLocaleOf,
  translationsOf,
} from '../app/lib/translations.ts'

describe('the source a new translation translates', () => {
  const site = { defaultLocale: 'en', localeFallbacks: { 'es-CL': ['es', 'pt'] } }

  it('is the first locale of its fallbacks with the entry, before the default locale', () => {
    expect(sourceLocaleOf('es-CL', site, ['en', 'pt', 'es'])).toBe('es')
    expect(sourceLocaleOf('es-CL', site, ['en', 'pt'])).toBe('pt')
    expect(sourceLocaleOf('es-CL', site, ['en'])).toBe('en')
    expect(sourceLocaleOf('fr', site, ['es', 'en'])).toBe('en')
  })

  it('is none when no locale it can translate has the entry', () => {
    expect(sourceLocaleOf('fr', site, ['es', 'fr'])).toBeUndefined()
    expect(sourceLocaleOf('en', site, ['en', 'es'])).toBeUndefined()
  })
})

function sourceWorld(compared: unknown, status = 200) {
  const sent: { operation: string; body: unknown }[] = []
  const markdown: Record<string, { markdown: string; createdAt: string }> = {
    'rev-then': { markdown: '# Hola', createdAt: '2026-10-29T12:00:00.000Z' },
    'rev-now': { markdown: '# Hola, otra vez', createdAt: '2026-10-30T12:00:00.000Z' },
  }
  const api = createApi({
    text: () => en.api,
    fetch: async (input, init) => {
      const path = typeof input === 'string' ? input : ''
      const operation = path.slice('/v1/ops/'.length)
      const body: { id?: string } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}')
      sent.push({ operation, body })
      if (operation === 'compare_translation') return Response.json(compared, { status })
      if (operation === 'get_revision')
        return Response.json({ outcome: 'ok', revision: markdown[body.id ?? ''] })
      return Response.json({ outcome: 'saved' })
    },
    auth,
    here: () => '/admin/entries',
  })
  return { api, sent }
}

describe('what changed in the source of a translation', () => {
  const ok = {
    outcome: 'ok',
    translation: { id: 'en-1', locale: 'en', revision: 'rev-en' },
    source: { id: 'es-1', locale: 'es', from: 'rev-then', against: 'rev-now' },
    aligned: false,
    sections: [{ id: 's1', heading: 'Uno', change: 'changed' }],
    fields: ['title'],
  }

  it('is the source as it was translated and as the site publishes it, with what changed', async () => {
    const { api, sent } = sourceWorld(ok)
    expect(await sourceChanges(api, 'en-1')).toEqual({
      source: { id: 'es-1', locale: 'es', against: 'rev-now' },
      sections: [{ id: 's1', heading: 'Uno', change: 'changed' }],
      fields: ['title'],
      translatedAt: '2026-10-29T12:00:00.000Z',
      before: '# Hola',
      now: '# Hola, otra vez',
    })
    expect(sent[0]).toEqual({ operation: 'compare_translation', body: { id: 'en-1' } })
  })

  it('starts from nothing when the source had no revision when translated', async () => {
    const { api } = sourceWorld({ ...ok, source: { ...ok.source, from: null } })
    const changes = await sourceChanges(api, 'en-1')
    expect([changes?.before, changes?.translatedAt, changes?.now]).toEqual([
      '',
      null,
      '# Hola, otra vez',
    ])
  })

  it('is none when the source publishes nothing, or the translation records no source', async () => {
    const unpublished = sourceWorld({ ...ok, source: { ...ok.source, against: null } })
    expect(await sourceChanges(unpublished.api, 'en-1')).toBeNull()
    const none = sourceWorld({ code: 'no_source', message: 'none', fix: 'none' }, 409)
    expect(await sourceChanges(none.api, 'en-1')).toBeNull()
  })

  it('is marked as up to date by saving the translation as it is, from what the source publishes', async () => {
    const { api, sent } = sourceWorld(ok)
    const outcome = await markUpToDate(
      api,
      { id: 'en-1', version: 4, markdown: '# Hello' },
      { id: 'es-1', locale: 'es', against: 'rev-now' },
    )
    expect(outcome).toBe('saved')
    expect(sent).toEqual([
      {
        operation: 'update_draft',
        body: {
          id: 'en-1',
          version: 4,
          markdown: '# Hello',
          translatedFrom: { locale: 'es', revision: 'rev-now' },
        },
      },
    ])
  })
})

interface Stored {
  readonly locale: string
  readonly slug: string
  readonly translationGroup: string | null
}

function world(stored: readonly Stored[]) {
  const asked: string[] = []
  const api = createApi({
    text: () => en.api,
    fetch: async (input, init) => {
      const path = typeof input === 'string' ? input : input instanceof URL ? input.pathname : ''
      const body: { locale?: string; slug?: string; translationGroup?: string } = JSON.parse(
        typeof init?.body === 'string' ? init.body : '{}',
      )
      const operation = path.slice('/v1/ops/'.length)
      asked.push(operation)
      const summary = (entry: Stored) => ({
        id: `${entry.locale}-${entry.slug}`,
        collection: 'pages',
        locale: entry.locale,
        slug: entry.slug,
        slugPath: entry.slug,
        translationGroup: entry.translationGroup,
        frontmatter: {},
      })
      if (operation === 'get_entry') {
        const found = stored.find((e) => e.locale === body.locale && e.slug === body.slug)
        return found === undefined
          ? Response.json({ code: 'not_found', message: 'none', fix: 'none' }, { status: 404 })
          : Response.json({ outcome: 'ok', entry: summary(found) })
      }
      const entries = stored
        .filter(
          (e) => operation !== 'get_translations' || e.translationGroup === body.translationGroup,
        )
        .map(summary)
      return Response.json({ outcome: 'ok', entries, nextCursor: null })
    },
    auth,
    here: () => '/admin/entries',
  })
  return { api, asked }
}

const auth: Auth = {
  signIn: async () => {},
  switchSite: async () => {},
  complete: async () => '/',
  token: async () => 'access-1',
  forget: () => {},
  signOut: async () => {},
}

describe('the translations an entry links to', () => {
  const stored: Stored[] = [
    { locale: 'en', slug: 'features', translationGroup: null },
    { locale: 'es', slug: 'features', translationGroup: null },
    { locale: 'es', slug: 'pricing', translationGroup: null },
    { locale: 'en', slug: 'launch', translationGroup: 'launch' },
    { locale: 'es', slug: 'lanzamiento', translationGroup: 'launch' },
  ]

  it('are the entries of its translation group, when its collection groups them', async () => {
    const { api, asked } = world(stored)
    const found = await translationsOf(
      api,
      { collection: 'pages', locale: 'en', slugPath: 'launch', translationGroup: 'launch' },
      { translationGroupField: 'translationGroup' },
      ['en', 'es'],
    )
    expect(found.map((e) => `${e.locale}/${e.slug}`)).toEqual(['en/launch', 'es/lanzamiento'])
    expect(asked).toEqual(['get_translations'])
  })

  it('are the entries with its slug in the other locales, when its collection has no group', async () => {
    const { api } = world(stored)
    const found = await translationsOf(
      api,
      { collection: 'pages', locale: 'en', slugPath: 'features', translationGroup: null },
      { translationGroupField: null },
      ['en', 'es', 'pt'],
    )
    expect(found.map((e) => `${e.locale}/${e.slug}`)).toEqual(['en/features', 'es/features'])
  })

  it('are the one entry of each locale, in a singleton', async () => {
    const { api, asked } = world([
      { locale: 'es', slug: 'inicio', translationGroup: null },
      { locale: 'en', slug: 'home', translationGroup: null },
    ])
    const found = await translationsOf(
      api,
      { collection: 'home', locale: 'en', slugPath: 'home', translationGroup: null },
      { singleton: true, translationGroupField: null },
      ['en', 'es'],
    )
    expect(found.map((e) => `${e.locale}/${e.slug}`)).toEqual(['en/home', 'es/inicio'])
    expect(asked).toEqual(['list_entries'])
  })
})
