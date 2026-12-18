import { describe, expect, it } from 'vite-plus/test'

import { en } from '../app/i18n/en.ts'
import { es } from '../app/i18n/es.ts'
import { initialLocale, startingCatalog, type Locale } from '../app/i18n/index.ts'

describe('the language the admin starts in', () => {
  it('is the one chosen, whatever the browser asks for', () => {
    expect(initialLocale('es', ['en-US'])).toBe('es')
    expect(initialLocale('en', ['es-CL', 'es'])).toBe('en')
  })

  it('is else the first language of the browser that the admin speaks, or English', () => {
    expect(initialLocale(null, ['es-MX', 'en'])).toBe('es')
    expect(initialLocale(null, ['en-US', 'es'])).toBe('en')
    expect(initialLocale(null, ['fr-FR', 'es-AR', 'en'])).toBe('es')
    expect(initialLocale('fr', ['de-DE', 'ja'])).toBe('en')
  })
})

describe('the catalog the admin starts with', () => {
  const loading = (present: readonly Locale[]) => async (locale: Locale) => {
    if (!present.includes(locale)) throw new TypeError('Importing a module script failed.')
    return locale === 'es' ? es : en
  }

  it.each([
    { present: ['en', 'es'] as const, first: 'es' as const, starts: 'es' as const },
    { present: ['en'] as const, first: 'es' as const, starts: 'en' as const },
    { present: ['es'] as const, first: 'en' as const, starts: 'es' as const },
  ])(
    'is in $starts when $first is asked and $present are there',
    async ({ present, first, starts }) => {
      let gone = 0

      const started = await startingCatalog(first, loading(present), () => {
        gone += 1
      })

      expect([started.locale, started.catalog === (starts === 'es' ? es : en), gone]).toEqual([
        starts,
        true,
        0,
      ])
    },
  )

  it('loads the admin again when neither catalog is there, as after a new deployment', async () => {
    let gone = 0

    const started = startingCatalog('es', loading([]), () => {
      gone += 1
    })

    await expect(started).rejects.toThrow('Importing a module script failed.')
    expect(gone).toBe(1)
  })
})
