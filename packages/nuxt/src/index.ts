import {
  addComponent,
  addImports,
  addPlugin,
  addServerHandler,
  addServerImports,
  addServerPlugin,
  createResolver,
  defineNuxtModule,
} from '@nuxt/kit'
import { secondsCacheRules } from './route-rules.ts'

/** The options of `hollware` in nuxt.config.ts. */
export interface ModuleOptions {
  /** The key of the site in the Hollware config. Required. */
  site: string
  /**
   * The service binding to the `Hollware` entrypoint of the Hollware Worker, by its name in the
   * site's wrangler.jsonc. When the Worker has it, every read goes over it: no network, no token.
   */
  binding: string
  /**
   * The service binding to the `HollwarePreview` entrypoint, by its name in wrangler.jsonc. With
   * it, the link of a preview of a ChangeSet opens the site as the ChangeSet makes it, for the
   * browser that opened it, and its pages are `private, no-store`. Without it, previews read
   * over HTTP when `url` and `token` are set.
   */
  previewBinding: string
  /**
   * The public URL of the Hollware, to read over HTTP when there is no binding: at build time on
   * another host, or a site off Cloudflare. It goes with `token`.
   */
  url?: string
  /**
   * A read token (`hw_read_`, from `hollware token create --read`). It stays on the server: pages
   * read through the site's own `/_hollware/` routes. Prefer the `NUXT_HOLLWARE_TOKEN` variable to
   * writing it here.
   */
  token?: string
  /** Whether pages carry `<meta name="generator" content="Hollware">`. */
  generator: boolean
  /**
   * How the pages that read Hollware are kept (S8):
   *
   * - `'purge'`: in Cloudflare's Workers Cache, which serves them without running the Worker, each
   *   tagged with what it showed, until Hollware's webhook to `/_hollware/webhook` (signed with
   *   `NUXT_HOLLWARE_WEBHOOK_SECRET`) marks what changed stale: a publish, an edit or an unpublish
   *   shows in seconds everywhere. A page the Worker fails to render again (an error or a `5xx`)
   *   is served as it was until it renders. It needs `"cache": { "enabled": true }` in the site's
   *   wrangler.jsonc.
   * - a number of seconds: kept by Nitro (`swr`) in each isolate, and rendered again in the
   *   background once that old; a change shows within that time.
   *
   * Errors are never kept. Off when not set.
   */
  cache?: number | 'purge'
  /** The secret of Hollware's webhook to this site, for `cache: 'purge'`; prefer `NUXT_HOLLWARE_WEBHOOK_SECRET`. */
  webhookSecret?: string
}

export type { PageEntry, PageSection } from './runtime/types.ts'
export type { EntryReadOptions } from './runtime/entry-options.ts'
export type {
  NavigationEntry,
  NavigationGroup,
  SiteMenu,
  SiteMenuEntry,
  SiteMenuItem,
} from '@hollware/client'

export const name = '@hollware/nuxt'

const ROUTES = [
  ['/_hollware/site', 'site'],
  ['/_hollware/entries/:collection', 'entries'],
  ['/_hollware/entry/:collection/:locale/:slug', 'entry'],
  ['/_hollware/translations/:collection/:group', 'translations'],
  ['/_hollware/navigation/:collection', 'navigation'],
  ['/_hollware/menu/:name', 'menu'],
  ['/_hollware/page', 'page'],
] as const

export default defineNuxtModule<ModuleOptions>({
  meta: { name, configKey: 'hollware', compatibility: { nuxt: '>=4.6.0' } },
  defaults: { site: '', binding: 'HOLLWARE', previewBinding: 'HOLLWARE_PREVIEW', generator: true },
  setup(options, nuxt) {
    if (options.site === '') {
      throw new Error(
        '@hollware/nuxt: set hollware.site in nuxt.config.ts to the key of your site in the Hollware config.',
      )
    }
    const resolver = createResolver(import.meta.url)
    const resolve = (path: string) => resolver.resolve(path)
    nuxt.options.runtimeConfig['hollware'] = {
      site: options.site,
      binding: options.binding,
      previewBinding: options.previewBinding,
      url: options.url ?? '',
      token: options.token ?? '',
      webhookSecret: options.webhookSecret ?? '',
    }
    addServerImports([{ name: 'useHollware', from: resolve('./runtime/server/reader') }])
    for (const [route, handler] of ROUTES) {
      addServerHandler({
        route,
        method: 'get',
        handler: resolve(`./runtime/server/routes/${handler}`),
      })
    }
    addImports(
      [
        'useHollwareEntry',
        'useHollwareEntries',
        'useHollwareMenu',
        'useHollwareNavigation',
        'useHollwarePage',
        'useHollwareSite',
        'useHollwareTags',
        'useHollwareTranslations',
        'hollwareTags',
      ].map((imported) => ({ name: imported, from: resolve('./runtime/composables') })),
    )
    addComponent({
      name: 'HollwareContent',
      filePath: resolve('./runtime/components/HollwareContent'),
    })
    addComponent({
      name: 'HollwareImage',
      filePath: resolve('./runtime/components/HollwareImage'),
    })
    addComponent({
      name: 'HollwareLayout',
      filePath: resolve('./runtime/components/HollwareLayout'),
    })
    if (options.generator) addPlugin(resolve('./runtime/generator'))
    addPlugin({ src: resolve('./runtime/embed'), mode: 'server' })
    addPlugin({ src: resolve('./runtime/embed-client'), mode: 'client' })
    addServerPlugin(resolve('./runtime/server/preview'))
    addServerHandler({ middleware: true, handler: resolve('./runtime/server/preview-exchange') })
    if (options.cache === 'purge') {
      addServerPlugin(resolve('./runtime/server/cache'))
      addServerHandler({
        route: '/_hollware/webhook',
        method: 'post',
        handler: resolve('./runtime/server/routes/webhook'),
      })
    }
    if (typeof options.cache === 'number' && options.cache > 0) {
      nuxt.options.routeRules = {
        ...secondsCacheRules(options.cache),
        ...nuxt.options.routeRules,
      }
    }
  },
})
