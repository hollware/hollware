import { isSiteKey, type ResolvedSite } from '@hollware/core'
import type { Context, Hono } from 'hono'
import { statusOfRefusal } from '../ops/assets.ts'
import { putPartByToken } from '../ops/uploads.ts'
import type { SharedContext } from './operation-context.ts'
import type { GatewayEnv } from './types.ts'

export interface UploadUrlOptions {
  readonly sites: ReadonlyMap<string, ResolvedSite>
  readonly refresh?: (db: D1Database) => Promise<void>
  readonly context: (
    c: Context<GatewayEnv>,
    site: ResolvedSite,
    requestId: string,
  ) => Promise<SharedContext>
}

const UPLOAD_ID = /^upl_[0-9A-HJKMNP-TV-Z]{26}$/

const PART = /^[1-9]\d{0,4}$/

const LENGTH = /^\d{1,15}$/

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

const NOT_FOUND = () =>
  json(
    {
      code: 'not_found',
      message:
        'There is no upload at this URL: it was completed, it expired, or the URL is not one request_upload gave.',
      fix: 'PUT each part to the URL request_upload answered, or request the upload again.',
    },
    404,
  )

export function installUploadUrls(app: Hono<GatewayEnv>, options: UploadUrlOptions): void {
  app.put('/uploads/:site/:upload/:part', async (c) => {
    const { site: key, upload, part } = c.req.param()
    const token = c.req.query('token') ?? ''
    const body = c.req.raw.body
    if (!isSiteKey(key) || !UPLOAD_ID.test(upload) || !PART.test(part) || token === '') {
      await body?.cancel()
      return NOT_FOUND()
    }
    await options.refresh?.(c.env.DB)
    const site = options.sites.get(key)
    const context =
      site === undefined
        ? null
        : await options.context(c, site, c.get('requestId')).catch(async (error: unknown) => {
            await body?.cancel()
            throw error
          })
    const media = context?.media ?? null
    if (site === undefined || context === null || media === null) {
      await body?.cancel()
      return NOT_FOUND()
    }
    const declared = c.req.header('content-length') ?? ''
    if (!LENGTH.test(declared) || body === null) {
      await body?.cancel()
      return json(
        {
          code: 'length_required',
          message: 'The part has no Content-Length, or not a whole number of bytes.',
          fix: 'Send the part as the body of the request with its Content-Length, as any HTTP client does for a file.',
        },
        411,
      )
    }
    const result = await putPartByToken(
      media,
      context.clock.now(),
      { site: site.key, id: upload, part: Number(part) },
      token,
      { body, length: Number(declared) },
    )
    if (result.outcome === 'uploaded') return json(result, 200)
    const status = statusOfRefusal(result)
    return status === 404 ? NOT_FOUND() : json(result, status)
  })
}
