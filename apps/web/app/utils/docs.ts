import type { ContentVersionAlternate, Navigation, NavigationEntry } from '@hollware/core'
import type { PageEntry } from '@hollware/nuxt'

export const SECTIONS = ['start', 'guides', 'frameworks', 'concepts', 'reference'] as const
export type Section = (typeof SECTIONS)[number]

export const VERSION_SEGMENT = '[a-z0-9-]*\\.[a-z0-9.-]*'

export interface DocPage {
  readonly slug: string
  readonly title: string
  readonly description: string
  readonly section: string
  readonly order: number
  readonly locale: string
}

export interface DocLink extends DocPage {
  readonly to: string
}

export function inLocale(path: string, locale: string): string {
  const bare = path.replace(/^\/es(?=\/)/, '')
  return locale === 'en' ? bare : `/${locale}${bare}`
}

export const markdownOfPath = (path: string) => path.replace(/\/$/, '.md')

const text = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback)

export function docPage(entry: PageEntry): DocPage {
  const front = entry.frontmatter
  return {
    slug: entry.slug,
    title: text(front['title'], entry.slug),
    description: text(front['description'], ''),
    section: text(front['section'], 'guides'),
    order: typeof front['order'] === 'number' ? front['order'] : 999,
    locale: entry.locale,
  }
}

function linkOf(
  entry: NavigationEntry,
  section: string | null,
  navigation: Navigation,
  locale: string,
): DocLink[] {
  if (entry.path === null) return []
  return [
    {
      slug: entry.slug,
      title: entry.title,
      description: entry.description ?? '',
      section: section ?? 'guides',
      order: entry.order ?? 999,
      to: inLocale(entry.path, locale),
      locale: navigation.locale,
    },
  ]
}

function linksIn(
  navigation: Navigation | null | undefined,
  name: string | null,
  locale: string,
): DocLink[] {
  const group = navigation?.groups.find((candidate) => candidate.name === name)
  return navigation === null || navigation === undefined || group === undefined
    ? []
    : group.entries.flatMap((entry) => linkOf(entry, name, navigation, locale))
}

export function docLinks(
  own: Navigation | null | undefined,
  locale = 'en',
  fallback: Navigation | null = null,
): DocLink[] {
  const names = [...(own?.groups ?? []), ...(fallback?.groups ?? [])].map((group) => group.name)
  const unique = [...new Set(names)]
  const ordered = [
    ...unique.filter((name) => name !== null),
    ...unique.filter((name) => name === null),
  ]
  const translated = new Set(
    own?.groups.flatMap((group) => group.entries.map((entry) => entry.slug)),
  )
  return ordered.flatMap((name) => {
    const links = linksIn(own, name, locale)
    if (fallback === null) return links
    return [
      ...links,
      ...linksIn(fallback, name, locale).filter((link) => !translated.has(link.slug)),
    ].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, locale))
  })
}

export interface Heading {
  readonly id: string
  readonly text: string
  readonly depth: 2 | 3
}

type Node = string | [string, Record<string, unknown>, ...Node[]]

function textOf(node: Node): string {
  if (typeof node === 'string') return node
  const [, , ...children] = node
  return children.map(textOf).join('')
}

export function headingsOf(document: unknown): Heading[] {
  if (typeof document !== 'object' || document === null || !('nodes' in document)) return []
  const nodes = (document as { nodes: Node[] }).nodes
  return nodes.flatMap((node) => {
    if (typeof node === 'string') return []
    const [tag, props] = node
    const id = props['id']
    if ((tag !== 'h2' && tag !== 'h3') || typeof id !== 'string') return []
    return [{ id, text: textOf(node), depth: tag === 'h2' ? 2 : 3 } as const]
  })
}

export interface DocsVersion {
  readonly key: string
  readonly order: number
  readonly maintenance: string
  readonly indexing: string
}

export interface DocsVersions {
  readonly urlStrategy: string
  readonly versions: readonly DocsVersion[]
  readonly aliases: Readonly<Record<string, string>>
}

interface DescribedCollection {
  readonly name: string
  readonly contentVersions?: DocsVersions
}

export function docsVersionsOf(
  site: { readonly collections: readonly DescribedCollection[] } | null | undefined,
): DocsVersions | null {
  return site?.collections.find((one) => one.name === 'docs')?.contentVersions ?? null
}

const MAJOR = /^\d+\.x$/

export function versionIndexOf(versions: DocsVersions, key: string, locale: string): string {
  const clean = versions.urlStrategy === 'clean' && versions.aliases['stable'] === key
  return inLocale(clean ? '/docs/' : `/docs/${key}/`, locale)
}

function targetOf(
  versions: DocsVersions,
  key: string,
  alternates: readonly ContentVersionAlternate[],
  locale: string,
): { readonly to: string; readonly same: boolean } {
  const path = alternates.find((alternate) => alternate.contentVersion === key)?.path ?? null
  return path === null
    ? { to: versionIndexOf(versions, key, locale), same: false }
    : { to: inLocale(path, locale), same: true }
}

export interface VersionChoice {
  readonly key: string
  readonly to: string | null
}

export function versionChoices(
  versions: DocsVersions | null,
  current: string | undefined,
  alternates: readonly ContentVersionAlternate[],
  locale: string,
): VersionChoice[] {
  if (versions === null || current === undefined) return []
  const majors = versions.versions
    .filter((version) => MAJOR.test(version.key))
    .sort((a, b) => a.order - b.order)
  if (majors.length < 2) return []
  return majors.map((version) => ({
    key: version.key,
    to: version.key === current ? null : targetOf(versions, version.key, alternates, locale).to,
  }))
}

export interface VersionWords {
  readonly reading: (key: string) => string
  readonly prerelease: (key: string) => string
  readonly samePage: (key: string) => string
  readonly index: (key: string) => string
}

export interface VersionBanner {
  readonly text: string
  readonly link: { readonly label: string; readonly to: string }
}

export function versionBanner(
  versions: DocsVersions | null,
  current: string | undefined,
  alternates: readonly ContentVersionAlternate[],
  locale: string,
  words: VersionWords,
): VersionBanner | null {
  const stable = versions?.aliases['stable']
  if (versions === null || stable === undefined || current === undefined || current === stable)
    return null
  const shown = versions.versions.find((version) => version.key === current)
  const target = targetOf(versions, stable, alternates, locale)
  return {
    text: shown?.maintenance === 'prerelease' ? words.prerelease(current) : words.reading(current),
    link: { label: target.same ? words.samePage(stable) : words.index(stable), to: target.to },
  }
}

export interface IndexedVersion {
  readonly contentVersion?: string
  readonly index: string
}

export function indexedVersions(versions: DocsVersions | null): IndexedVersion[] {
  if (versions === null) return [{ index: '/docs/' }]
  return versions.versions
    .filter((version) => version.indexing === 'index')
    .map((version) => ({
      contentVersion: version.key,
      index: versionIndexOf(versions, version.key, 'en'),
    }))
}

export function defaultIndexed(versions: DocsVersions | null): boolean {
  if (versions === null) return true
  const stable = versions.aliases['stable']
  return versions.versions.some((version) => version.key === stable && version.indexing === 'index')
}
