import { defineEventHandler, setResponseHeader } from 'h3'
import { defaultIndexed, docLinks, docsVersionsOf, markdownOfPath } from '../../app/utils/docs'
import { markdownPathOf, ORIGIN } from '../../app/utils/pages'
import { listedPages, type ListedPage } from '../utils/pages'

const SUMMARY =
  'An open-source headless CMS for the agent era, native to Cloudflare Workers. Agents write Markdown over MCP, contracts validate every write, each site keeps its content in its own SQLite Durable Object, and sites read published content over Workers RPC.'

const PRODUCT = ['features', 'compare', 'install'] as const

const line = (page: ListedPage) =>
  `- [${page.title}](${ORIGIN}${markdownPathOf(page.collection, page.slug, 'en')}): ${page.description}`

export default defineEventHandler(async (event) => {
  const { site, reader } = useHollware(event)
  const [pages, navigation, described] = await Promise.all([
    listedPages(reader, site),
    reader.getNavigation(site, 'docs', { locale: 'en' }),
    reader.describeSite(site),
  ])
  const docs = defaultIndexed(docsVersionsOf(described.site)) ? docLinks(navigation) : []
  const shown = pages.filter((page) => !page.noindex)
  const home = shown.find((page) => page.collection === 'home')
  const install = shown.find((page) => page.collection === 'pages' && page.slug === 'install')
  const product = [
    ...(home === undefined ? [] : [home]),
    ...PRODUCT.flatMap((slug) =>
      shown.filter((page) => page.collection === 'pages' && page.slug === slug),
    ),
  ]
  const glossary = shown.filter((page) => page.collection === 'glossary')
  const lines = [
    '# Hollware',
    '',
    `> ${home?.description || SUMMARY}`,
    '',
    install === undefined
      ? 'Install with `npm create hollware <dir> --owner-email <address>`. Each page below is Markdown.'
      : `To install it, an agent follows ${ORIGIN}/install.md. Each page below is Markdown.`,
    '',
    `Every page in one file: ${ORIGIN}/llms-full.txt`,
    '',
    ...(product.length === 0 ? [] : ['## Product', '', ...product.map(line), '']),
    ...(glossary.length === 0 ? [] : ['## Glossary', '', ...glossary.map(line), '']),
    '## Docs',
    '',
    ...docs.map(
      (doc) => `- [${doc.title}](${ORIGIN}${markdownOfPath(doc.to)}): ${doc.description}`,
    ),
    `- [MCP tools](${ORIGIN}/reference/mcp-tools.md): every tool of the MCP server, its scopes and its input schema`,
    `- [Read API](${ORIGIN}/reference/read-api.md): every endpoint of /v1, what it answers and its parameters`,
    `- [Webhook events](${ORIGIN}/reference/events.md): every event a webhook gets, its fields, and how to verify it`,
    '',
  ]
  setResponseHeader(event, 'content-type', 'text/plain; charset=utf-8')
  return lines.join('\n')
})
