import { createClient, type HollwareReader } from '@hollware/client'
import { createError, type H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { changesetPreviewOf } from './changeset.ts'
import {
  entryTags,
  fallbackTags,
  groupTags,
  listTags,
  menuTags,
  navigationTags,
  recordTags,
  siteTags,
} from '../tags.ts'

interface HollwareConfig {
  readonly site: string
  readonly binding: string
  readonly url: string
  readonly token: string
}

function isReader(value: unknown): value is HollwareReader {
  return typeof value === 'object' && value !== null && 'getEntry' in value
}

export function useHollware(event: H3Event): { site: string; reader: HollwareReader } {
  const config = useRuntimeConfig(event)['hollware'] as HollwareConfig
  const candidate = changesetPreviewOf(event)
  if (candidate !== undefined) return { site: config.site, reader: candidate }
  const env: unknown = event.context['cloudflare']?.env
  const binding =
    typeof env === 'object' && env !== null ? Reflect.get(env, config.binding) : undefined
  if (isReader(binding)) {
    return { site: config.site, reader: tagging(event, createClient({ binding })) }
  }
  if (config.url !== '' && config.token !== '') {
    return {
      site: config.site,
      reader: tagging(event, createClient({ url: config.url, token: config.token })),
    }
  }
  throw createError({
    statusCode: 500,
    statusMessage: `Hollware: the Worker has no binding ${config.binding}, and hollware.url with a read token (NUXT_HOLLWARE_TOKEN) is not set.`,
  })
}

function tagging(event: H3Event, reader: HollwareReader): HollwareReader {
  return {
    getEntry: async (...args) => {
      const answer = await reader.getEntry(...args)
      recordTags(event, [
        ...entryTags(answer.entry),
        ...fallbackTags(args[1], answer.fallbackFor, answer.entry?.contentVersion),
      ])
      return answer
    },
    listEntries: async (...args) => {
      const answer = await reader.listEntries(...args)
      recordTags(event, listTags(args[1], args[2]?.locale, answer.entries, answer.contentVersion))
      for (const locale of answer.locales ?? []) {
        recordTags(event, navigationTags(args[1], locale, answer.contentVersion))
      }
      return answer
    },
    getTranslations: async (...args) => {
      const answer = await reader.getTranslations(...args)
      recordTags(event, groupTags(args[1], args[2], answer.entries ?? [], args[3]?.contentVersion))
      return answer
    },
    getNavigation: async (...args) => {
      const answer = await reader.getNavigation(...args)
      for (const locale of answer.locales ?? [answer.locale]) {
        recordTags(event, navigationTags(args[1], locale, answer.contentVersion))
      }
      return answer
    },
    resolvePath: async (...args) => {
      const answer = await reader.resolvePath(...args)
      if (answer.outcome !== 'not_found') {
        recordTags(event, navigationTags(answer.collection, answer.locale, answer.contentVersion))
      }
      if (answer.outcome === 'ok') {
        recordTags(
          event,
          fallbackTags(answer.collection, answer.fallbackFor, answer.contentVersion),
        )
      }
      return answer
    },
    getMenu: async (...args) => {
      const answer = await reader.getMenu(...args)
      recordTags(event, menuTags(answer))
      return answer
    },
    describeSite: async (...args) => {
      const answer = await reader.describeSite(...args)
      recordTags(event, siteTags())
      return answer
    },
    search: (...args) => reader.search(...args),
    listRedirects: (...args) => reader.listRedirects(...args),
  }
}
