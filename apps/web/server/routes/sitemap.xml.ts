import { defineEventHandler, setResponseHeader } from 'h3'
import { docLinks, docsVersionsOf, indexedVersions, inLocale } from '../../app/utils/docs'
import { pathOf } from '../../app/utils/pages'
import { sitemapOf, type SitemapUrl } from '../../app/utils/seo'
import { listedPages } from '../utils/pages'

const REFERENCE = ['/reference/mcp-tools/', '/reference/read-api/', '/reference/events/']

type Reader = ReturnType<typeof useHollware>['reader']

const both = (en: string, es: string): SitemapUrl['alternates'] => ({ en, es })

async function docsUrls(
  reader: Reader,
  site: string,
  version: { readonly contentVersion?: string; readonly index: string },
): Promise<SitemapUrl[]> {
  const chosen =
    version.contentVersion === undefined ? {} : { contentVersion: version.contentVersion }
  const [english, spanish, docs] = await Promise.all([
    reader.getNavigation(site, 'docs', { locale: 'en', ...chosen }),
    reader.getNavigation(site, 'docs', { locale: 'es', fallback: false, ...chosen }),
    reader.listEntries(site, 'docs', { locale: 'en', limit: 100, ...chosen }).catch(() => null),
  ])
  const modified = new Map(
    docs?.outcome === 'ok' ? docs.entries.map((entry) => [entry.slug, entry.updatedAt]) : [],
  )
  const translated = new Map(docLinks(spanish, 'es').map((doc) => [doc.slug, doc.to]))
  const index = both(version.index, inLocale(version.index, 'es'))
  return [
    { path: version.index, alternates: index },
    { path: inLocale(version.index, 'es'), alternates: index },
    ...docLinks(english).flatMap((doc) => {
      const es = translated.get(doc.slug)
      const alternates = es === undefined ? null : both(doc.to, es)
      const day = modified.get(doc.slug) ?? null
      return [
        { path: doc.to, modified: day, alternates },
        ...(es === undefined ? [] : [{ path: es, modified: day, alternates }]),
      ]
    }),
  ]
}

export default defineEventHandler(async (event) => {
  const { site, reader } = useHollware(event)
  const [pages, described] = await Promise.all([
    listedPages(reader, site),
    reader.describeSite(site),
  ])
  const docs = await Promise.all(
    indexedVersions(docsVersionsOf(described.site)).map((version) =>
      docsUrls(reader, site, version),
    ),
  )
  const urls: SitemapUrl[] = [
    ...pages
      .filter((page) => !page.noindex)
      .flatMap((page) => {
        const en = pathOf(page.collection, page.slug, 'en')
        const es = pathOf(page.collection, page.slug, 'es')
        const alternates = page.locales.includes('es') ? both(en, es) : null
        return [
          { path: en, modified: page.modified, alternates },
          ...(alternates === null ? [] : [{ path: es, modified: page.modified, alternates }]),
        ]
      }),
    ...docs.flat(),
    ...REFERENCE.flatMap((path) => {
      const alternates = both(path, `/es${path}`)
      return [
        { path, alternates },
        { path: `/es${path}`, alternates },
      ]
    }),
  ]
  setResponseHeader(event, 'content-type', 'application/xml; charset=utf-8')
  return sitemapOf(urls)
})
