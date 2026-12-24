import type { NuxtPage } from 'nuxt/schema'
import { VERSION_SEGMENT } from './app/utils/docs'

function named(page: NuxtPage): NuxtPage {
  return {
    ...page,
    ...(page.name === undefined ? {} : { name: `es-${page.name}` }),
    ...(page.children === undefined ? {} : { children: page.children.map(named) }),
  }
}

const VERSIONED: Readonly<Record<string, string>> = {
  docs: `/docs/:version(${VERSION_SEGMENT})`,
  'docs-slug': `/docs/:version(${VERSION_SEGMENT})/:slug()`,
}

function versioned(pages: NuxtPage[]): NuxtPage[] {
  return pages.flatMap((page) => {
    const path = page.name === undefined ? undefined : VERSIONED[page.name]
    return path === undefined ? [] : [{ ...page, name: `${page.name}-version`, path }]
  })
}

function inSpanish(pages: NuxtPage[]): NuxtPage[] {
  return pages.map((page) => ({
    ...named(page),
    path: page.path === '/' ? '/es' : `/es${page.path}`,
  }))
}

export default defineNuxtConfig({
  compatibilityDate: '2026-10-06',
  buildDir: '.nuxt',
  modules: ['@nuxt/ui', '@hollware/nuxt'],
  css: ['~/assets/css/main.css'],
  hollware: { site: 'docs', cache: 'purge' },
  ui: { colorMode: false },
  fonts: { devtools: false },
  icon: { serverBundle: { collections: ['lucide'] }, clientBundle: { scan: true } },
  hooks: {
    'pages:extend'(pages) {
      pages.push(...versioned(pages))
      pages.push(...inSpanish(pages))
    },
  },
  app: {
    head: {
      htmlAttrs: { class: 'dark' },
      link: [
        { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      ],
    },
  },
  routeRules: {
    '/media-kit/**': { headers: { 'x-robots-tag': 'noindex' } },
    '/es/media-kit/**': { headers: { 'x-robots-tag': 'noindex' } },
    '/media-kit.md': { headers: { 'x-robots-tag': 'noindex' } },
    '/es/media-kit.md': { headers: { 'x-robots-tag': 'noindex' } },
    '/**': {
      headers: {
        'content-security-policy-report-only':
          "default-src 'self'; connect-src 'self'; img-src 'self' data: https://cms.demo.hollware.com; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'",
      },
    },
  },
  nitro: {
    preset: 'cloudflare_module',
    cloudflare: { deployConfig: true, nodeCompat: false },
  },
  telemetry: false,
})
