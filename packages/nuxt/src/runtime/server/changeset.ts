import {
  candidateReader,
  createPreviewClient,
  clearedSessionCookie,
  isPreviewRefusal,
  previewSessionOf,
  type HollwarePreviewReader,
  type HollwareReader,
} from '@hollware/client'
import { appendResponseHeader, createError, getHeader, toWebRequest, type H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { requestUrl } from './url.ts'

export function configured(event: H3Event, key: string): string {
  const config: unknown = useRuntimeConfig(event)['hollware']
  const value = typeof config === 'object' && config !== null ? Reflect.get(config, key) : ''
  return typeof value === 'string' ? value : ''
}

function isPreviewReader(value: unknown): value is HollwarePreviewReader {
  return typeof value === 'object' && value !== null && 'redeem' in value
}

export function previewBinding(event: H3Event): HollwarePreviewReader | undefined {
  const env: unknown = event.context['cloudflare']?.env
  const binding =
    typeof env === 'object' && env !== null
      ? Reflect.get(env, configured(event, 'previewBinding'))
      : undefined
  if (isPreviewReader(binding)) return binding
  const url = configured(event, 'url')
  const token = configured(event, 'token')
  return url !== '' && token !== '' ? createPreviewClient({ url, token }) : undefined
}

export function webRequest(event: H3Event): Request {
  const request: unknown = event.context['cloudflare']?.request
  return request instanceof Request ? request : toWebRequest(event)
}

export function changesetPreviewOf(event: H3Event): HollwareReader | undefined {
  const preview = previewBinding(event)
  if (preview === undefined) return undefined
  const url = requestUrl(event)
  const session = previewSessionOf(
    new Request(url, { headers: { cookie: getHeader(event, 'cookie') ?? '' } }),
  )
  if (session === undefined) return undefined
  const reader = candidateReader(preview, {
    site: configured(event, 'site'),
    session,
    origin: url.origin,
  })
  const refused = (error: unknown): never => {
    if (!isPreviewRefusal(error)) throw error
    appendResponseHeader(event, 'set-cookie', clearedSessionCookie(url))
    throw createError({ statusCode: 404, statusMessage: 'Not found in Hollware' })
  }
  return {
    getEntry: (...args) => reader.getEntry(...args).catch(refused),
    listEntries: (...args) => reader.listEntries(...args).catch(refused),
    getTranslations: (...args) => reader.getTranslations(...args).catch(refused),
    getNavigation: (...args) => reader.getNavigation(...args).catch(refused),
    resolvePath: (...args) => reader.resolvePath(...args).catch(refused),
    getMenu: (...args) => reader.getMenu(...args).catch(refused),
    describeSite: (...args) => reader.describeSite(...args).catch(refused),
    search: (...args) => reader.search(...args).catch(refused),
    listRedirects: (...args) => reader.listRedirects(...args).catch(refused),
  }
}
