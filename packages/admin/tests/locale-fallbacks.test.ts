import { describe, expect, it } from 'vite-plus/test'

import { sitePreset } from '@hollware/core'

import { chainsToEdit, chainsToSave, withChains } from '../app/lib/locale-fallbacks.ts'

describe('the fallbacks of the locales, in the settings', () => {
  it('are edited for every locale but the default one, empty when it has none', () => {
    expect(chainsToEdit(['en', 'es', 'es-CL'], 'en', { 'es-CL': ['es', 'en'] })).toEqual({
      es: [],
      'es-CL': ['es', 'en'],
    })
  })

  it('are saved for the locales of the site that fall back to another of them', () => {
    expect(
      chainsToSave(['en', 'es', 'es-CL'], 'en', {
        en: ['es'],
        es: [],
        'es-CL': ['es', 'es-CL', 'pt', 'es', 'en'],
        pt: ['en'],
      }),
    ).toEqual({ 'es-CL': ['es', 'en'] })
    expect(chainsToSave(['en', 'es'], 'en', { es: [] })).toBeUndefined()
  })
})

describe('a site definition with fallbacks', () => {
  const { localeFallbacks: _none, ...plain } = sitePreset('empty', ['en', 'es'], 'en')
  const definition = { ...plain, localeFallbacks: { es: ['en'] } }

  it('replaces the fallbacks it had, and has none when none is left', () => {
    expect(withChains(definition, { es: ['fr'] })).toEqual({
      ...definition,
      localeFallbacks: { es: ['fr'] },
    })
    expect(withChains(definition, undefined)).toEqual(plain)
    expect(withChains(definition, undefined)).not.toHaveProperty('localeFallbacks')
  })
})
