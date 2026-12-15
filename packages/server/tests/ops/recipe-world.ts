import type { OperationByName } from '@hollware/core'
import type * as z from 'zod'

export const PAGES = {
  locales: ['en', 'es'],
  defaultLocale: 'en',
  collections: {
    pages: {
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          cover: { type: 'string' },
          ctaUrl: { type: 'string' },
          layout: { type: 'string' },
        },
      },
      routes: { en: '/:slug/', es: '/es/:slug/' },
    },
  },
}

export type RecipeNodes = z.input<OperationByName<'set_recipe'>['input']>['nodes']

export const LANDING: RecipeNodes = [
  { depth: 0, kind: 'stack', props: { gap: 'lg' } },
  { depth: 1, kind: 'heading', props: { level: 1 }, bind: { field: 'title' } },
  { depth: 1, kind: 'slot', props: { name: 'intro' }, bind: { section: 'Intro' } },
  { depth: 1, kind: 'button', props: { variant: 'primary' }, bind: { field: 'ctaUrl' } },
  { depth: 2, kind: 'text', bind: { text: { en: 'Start now', es: 'Empieza' } } },
]
