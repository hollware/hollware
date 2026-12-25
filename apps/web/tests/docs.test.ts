import type { Navigation } from '@hollware/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import {
  defaultIndexed,
  docLinks,
  docsRelease,
  indexedVersions,
  markdownOfPath,
  versionBanner,
  versionChoices,
  VERSION_SEGMENT,
  type DocsVersions,
} from '../app/utils/docs.ts'
import { FACTS } from '../app/utils/pages.ts'
import { en } from '../app/i18n/en.ts'
import { es } from '../app/i18n/es.ts'

const VERSIONS: DocsVersions = {
  urlStrategy: 'clean',
  versions: [
    { key: '3.x', order: 3, maintenance: 'prerelease', indexing: 'noindex' },
    { key: '2.x', order: 2, maintenance: 'supported', indexing: 'index' },
    { key: '2.1-beta', order: 4, maintenance: 'prerelease', indexing: 'noindex' },
    { key: '1.x', order: 1, maintenance: 'deprecated', indexing: 'noindex' },
  ],
  aliases: { stable: '2.x' },
}

const alternate = (contentVersion: string, path: string) => ({
  contentVersion,
  label: contentVersion,
  path,
  url: null,
})

describe('the version selector of the docs', () => {
  it('lists the major versions in their order, linking the same page where it exists', () => {
    expect(versionChoices(VERSIONS, '1.x', [alternate('2.x', '/docs/install/')], 'en')).toEqual([
      { key: '1.x', to: null },
      { key: '2.x', to: '/docs/install/' },
      { key: '3.x', to: '/docs/3.x/' },
    ])
  })

  it('links the docs of a version without the page, and keeps the reader in Spanish', () => {
    expect(
      versionChoices(VERSIONS, '2.x', [alternate('1.x', '/es/docs/1.x/install/')], 'es'),
    ).toEqual([
      { key: '1.x', to: '/es/docs/1.x/install/' },
      { key: '2.x', to: null },
      { key: '3.x', to: '/es/docs/3.x/' },
    ])
    expect(
      versionChoices(VERSIONS, '2.x', [alternate('1.x', '/docs/1.x/install/')], 'es')[0],
    ).toEqual({ key: '1.x', to: '/es/docs/1.x/install/' })
  })

  it('shows nothing for docs without versions or with one major version', () => {
    const one: DocsVersions = {
      urlStrategy: 'clean',
      versions: [
        { key: '1.x', order: 1, maintenance: 'supported', indexing: 'index' },
        { key: 'next', order: 2, maintenance: 'prerelease', indexing: 'noindex' },
      ],
      aliases: { stable: '1.x' },
    }

    expect(versionChoices(null, undefined, [], 'en')).toEqual([])
    expect(versionChoices(one, '1.x', [], 'en')).toEqual([])
  })
})

describe('the release of Hollware the docs name', () => {
  const release = {
    label: 'v2.4.1',
    to: 'https://github.com/hollware/hollware/blob/main/packages/server/CHANGELOG.md#241',
  }

  it('is the one the site is built from, linking its notes, in docs without versions and in the default one', () => {
    expect(docsRelease(null, undefined, '2.4.1')).toEqual(release)
    expect(docsRelease(VERSIONS, '2.x', '2.4.1')).toEqual(release)
    expect(docsRelease(VERSIONS, undefined, '2.4.1')).toEqual(release)
  })

  it('has its notes in the changelog it links, under the anchor of the link, or names no release', () => {
    const notes = readFileSync(
      join(import.meta.dirname, '../../../packages/server/CHANGELOG.md'),
      'utf8',
    )
    const links = [...notes.matchAll(/^## (.+)$/gm)].map(
      ([, heading]) =>
        `https://github.com/hollware/hollware/blob/main/packages/server/CHANGELOG.md#${String(heading).replaceAll('.', '')}`,
    )
    const named = docsRelease(null, undefined, FACTS.version)?.to ?? 'no release'

    expect(FACTS.version.includes('-') || links.includes(named)).toBe(true)
  })

  it('is left out of the docs of another version, of a default one behind the release, and before it is stable', () => {
    expect(docsRelease(VERSIONS, '1.x', '2.4.1')).toBeNull()
    expect(docsRelease(null, '1.x', '2.4.1')).toBeNull()
    expect(docsRelease(VERSIONS, '3.x', '3.0.2')).toBeNull()
    expect(docsRelease(VERSIONS, '2.x', '3.0.2')).toBeNull()
    expect(docsRelease(null, undefined, '3.0.0-rc.1')).toBeNull()
  })
})

describe('the banner of a version that is not the default', () => {
  it('says which version the reader is in and links this page in the default one', () => {
    expect(
      versionBanner(VERSIONS, '1.x', [alternate('2.x', '/docs/install/')], 'en', en.docs.versions),
    ).toEqual({
      text: 'You are reading the docs of 1.x.',
      link: { label: 'See this page for 2.x', to: '/docs/install/' },
    })
  })

  it('links the docs of the default version when the page is not there, in Spanish', () => {
    expect(versionBanner(VERSIONS, '1.x', [], 'es', es.docs.versions)).toEqual({
      text: 'Estás leyendo la documentación de 1.x.',
      link: { label: 'Ver la documentación de 2.x', to: '/es/docs/' },
    })
  })

  it('tells a prerelease apart, and stays away from the default version and from docs without versions', () => {
    expect(versionBanner(VERSIONS, '3.x', [], 'en', en.docs.versions)?.text).toBe(
      'You are reading the docs of 3.x, a version not released yet.',
    )
    expect(versionBanner(VERSIONS, '2.x', [], 'en', en.docs.versions)).toBeNull()
    expect(versionBanner(null, undefined, [], 'en', en.docs.versions)).toBeNull()
  })
})

describe('what the sitemap and llms.txt list of the docs', () => {
  it('lists the versions search engines may index, each with its docs index', () => {
    const supported: DocsVersions = {
      ...VERSIONS,
      versions: [
        { key: '2.x', order: 2, maintenance: 'supported', indexing: 'index' },
        { key: '1.x', order: 1, maintenance: 'supported', indexing: 'index' },
        { key: '3.x', order: 3, maintenance: 'prerelease', indexing: 'noindex' },
      ],
    }

    expect(indexedVersions(supported)).toEqual([
      { contentVersion: '2.x', index: '/docs/' },
      { contentVersion: '1.x', index: '/docs/1.x/' },
    ])
    expect(indexedVersions(null)).toEqual([{ index: '/docs/' }])
  })

  it('leaves the docs out of llms.txt when the default version is not indexed', () => {
    const hidden: DocsVersions = {
      ...VERSIONS,
      versions: [
        { key: '2.x', order: 2, maintenance: 'supported', indexing: 'noindex' },
        { key: '1.x', order: 1, maintenance: 'supported', indexing: 'index' },
      ],
    }

    expect(defaultIndexed(VERSIONS)).toBe(true)
    expect(defaultIndexed(hidden)).toBe(false)
    expect(defaultIndexed(null)).toBe(true)
  })
})

describe('the links of the docs', () => {
  it('links each page at the path the server answers, and says the locale of one that falls back', () => {
    const navigation = (locale: string, path: string, of = locale): Navigation => ({
      outcome: 'ok',
      collection: 'docs',
      contentVersion: '1.x',
      locale,
      groups: [
        {
          name: 'start',
          entries: [
            {
              slug: 'install',
              title: 'Install',
              description: null,
              path,
              order: 1,
              parent: null,
              children: [],
              ...(of === locale ? {} : { locale: of }),
            },
          ],
        },
      ],
    })

    const fellBack = docLinks(navigation('es', '/es/docs/1.x/install/', 'en'), 'es')[0]

    expect(docLinks(navigation('en', '/docs/1.x/install/'))[0]?.to).toBe('/docs/1.x/install/')
    expect([fellBack?.to, fellBack?.locale]).toEqual(['/es/docs/1.x/install/', 'en'])
    expect(docLinks(navigation('es', '/es/docs/1.x/install/'), 'es')[0]?.locale).toBe('es')
    expect(markdownOfPath('/es/docs/install/')).toBe('/es/docs/install.md')
  })

  it('routes a segment with a dot to a version, and a slug to a page', () => {
    const version = new RegExp(`^${VERSION_SEGMENT}$`)

    expect(['1.x', '2.x', '2.1-beta'].filter((segment) => version.test(segment))).toEqual([
      '1.x',
      '2.x',
      '2.1-beta',
    ])
    expect(['install', 'a-concept', 'v2'].filter((segment) => version.test(segment))).toEqual([])
  })
})
