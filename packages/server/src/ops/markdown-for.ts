import {
  formatMarkdown,
  processMarkdown,
  type FormattedMarkdown,
  type ProcessMarkdownOptions,
  type ProcessResult,
  type ResolvedCollection,
  type ResolvedSite,
} from '@hollware/core'

function optionsFor(site: ResolvedSite, collection: ResolvedCollection): ProcessMarkdownOptions {
  return {
    components: [...collection.components.keys()],
    maxMarkdownBytes: collection.maxMarkdownBytes,
    routes: Object.fromEntries([...site.collections].map(([name, other]) => [name, other.routes])),
    depths: Object.fromEntries(
      [...site.collections].flatMap(([name, other]) =>
        other.nesting === null ? [] : [[name, other.nesting.maxDepth]],
      ),
    ),
    alternates: Object.fromEntries(
      [...site.collections].map(([name, other]) => [name, other.alternateRoutes]),
    ),
  }
}

export function processFor(
  site: ResolvedSite,
  collection: ResolvedCollection,
  markdown: string,
): Promise<ProcessResult> {
  return processMarkdown(markdown, optionsFor(site, collection))
}

export function formatFor(
  site: ResolvedSite,
  collection: ResolvedCollection,
  markdown: string,
): Promise<FormattedMarkdown> {
  return formatMarkdown(markdown, optionsFor(site, collection))
}
