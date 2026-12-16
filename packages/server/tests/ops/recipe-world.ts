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

const LEAN = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    ctaUrl: { type: 'string' },
    layout: { type: 'string' },
  },
}

const VERSIONED_ROUTES = { en: '/:contentVersion/:slug/', es: '/es/:contentVersion/:slug/' }

export const VERSIONED_PAGES = {
  ...PAGES,
  collections: {
    pages: { ...PAGES.collections.pages, routes: VERSIONED_ROUTES },
    'pages@2': { schema: LEAN, routes: VERSIONED_ROUTES },
  },
  contentVersions: {
    pages: {
      next: 3,
      aliases: { stable: '1.x' },
      versions: { pages: { key: '1.x', order: 1 }, 'pages@2': { key: '2.x', order: 2 } },
    },
  },
}
