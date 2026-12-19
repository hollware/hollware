import type { OperationByName, OperationName } from '@hollware/core'
import type * as z from 'zod'
import type { Messages } from '../i18n/en.ts'
import type { Auth } from './auth.ts'

export type Input<Name extends OperationName> = z.input<OperationByName<Name>['input']>
export type Output<Name extends OperationName> = z.output<OperationByName<Name>['output']>

export class ApiError extends Error {
  override readonly name = 'ApiError'
  readonly code: string
  readonly fix: string

  constructor(code: string, message: string, fix: string) {
    super(message)
    this.code = code
    this.fix = fix
  }
}

export function describe(error: unknown): string {
  return error instanceof ApiError ? `${error.message} ${error.fix}` : String(error)
}

export interface ApiDeps {
  readonly fetch: typeof fetch
  readonly auth: Auth
  readonly here: () => string
  readonly text: () => Messages['api']
  readonly written?: () => void
}

export const READS: ReadonlySet<OperationName> = new Set<OperationName>([
  'compare_content_versions',
  'compare_translation',
  'content_stats',
  'describe_site',
  'get_analytics',
  'get_asset',
  'get_changeset',
  'get_release',
  'get_entry',
  'get_menu',
  'get_operation',
  'get_recipe',
  'get_block_type',
  'get_review',
  'get_revision',
  'get_structure',
  'get_translations',
  'list_asset_usages',
  'list_assets',
  'list_backups',
  'list_changesets',
  'list_grants',
  'list_releases',
  'list_entries',
  'list_evidence',
  'list_operations',
  'list_redirects',
  'list_reviews',
  'list_revisions',
  'search',
  'validate',
])

interface Problem {
  readonly code?: string
  readonly message?: string
  readonly fix?: string
}

function pageLeftForSignIn(): Promise<never> {
  return new Promise<never>(() => {})
}

export function createApi(deps: ApiDeps) {
  const { text } = deps
  async function sendFor<Answer>(
    path: string,
    init: RequestInit,
    read: (response: Response) => Promise<Answer>,
  ): Promise<Answer> {
    const token = await deps.auth.token()
    if (token === null) {
      await deps.auth.signIn(deps.here())
      return pageLeftForSignIn()
    }
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${token}`)
    const response = await deps.fetch(path, { ...init, headers })
    if (response.status === 401) {
      deps.auth.forget()
      await deps.auth.signIn(deps.here())
      return pageLeftForSignIn()
    }
    if (response.ok) return read(response)
    const body: unknown = await response.json()
    const answer = (body ?? {}) as Problem & { problem?: Problem }
    const error = answer.problem ?? answer
    throw new ApiError(
      error.code ?? 'internal',
      error.message ?? text().answered(response.status),
      error.fix ?? text().tryAgain,
    )
  }
  const send = (path: string, init: RequestInit): Promise<unknown> =>
    sendFor(path, init, (response) => response.json() as Promise<unknown>)
  function operation<Name extends OperationName>(
    name: Name,
    input: Input<Name>,
    signal?: AbortSignal,
  ): Promise<Output<Name>> {
    return send(`/v1/ops/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      ...(signal === undefined ? {} : { signal }),
    }) as Promise<Output<Name>>
  }
  async function write<Answer>(answer: Promise<Answer>): Promise<Answer> {
    const done = await answer
    deps.written?.()
    return done
  }

  return {
    async call<Name extends OperationName>(
      name: Name,
      input: Input<Name>,
      signal?: AbortSignal,
    ): Promise<Output<Name>> {
      const answer = operation(name, input, signal)
      return READS.has(name) ? answer : write(answer)
    },

    async upload(
      file: Blob,
      described: { readonly filename: string; readonly alt: string },
    ): Promise<Output<'complete_upload'>> {
      const asked = await operation('request_upload', { ...described, bytes: file.size })
      const { upload, urls } = asked
      if (asked.outcome !== 'ready') return { ...asked, outcome: asked.outcome }
      if (upload === undefined || urls === undefined) {
        throw new ApiError('internal', text().answered(200), text().tryAgain)
      }
      try {
        let offset = 0
        for (const [index, { bytes }] of upload.parts.entries()) {
          const response = await deps.fetch(urls[index] ?? '', {
            method: 'PUT',
            body: file.slice(offset, offset + bytes),
          })
          if (!response.ok) {
            const body = (await response.json()) as Problem & { problem?: Problem }
            const error = body.problem ?? body
            throw new ApiError(
              error.code ?? 'internal',
              error.message ?? text().answered(response.status),
              error.fix ?? text().tryAgain,
            )
          }
          offset += bytes
        }
        return await write(operation('complete_upload', { id: upload.id }))
      } catch (error) {
        await send(`/v1/uploads/${encodeURIComponent(upload.id)}`, { method: 'DELETE' }).catch(
          () => undefined,
        )
        throw error
      }
    },

    async file(path: string): Promise<Blob> {
      return sendFor(`/v1/admin/${path}`, { method: 'GET' }, (response) => response.blob())
    },

    async backup(date: string): Promise<Blob> {
      return sendFor(`/v1/backups/${encodeURIComponent(date)}`, { method: 'GET' }, (response) =>
        response.blob(),
      )
    },

    async admin<Answer>(path: string, body?: unknown, signal?: AbortSignal): Promise<Answer> {
      if (body === undefined) {
        return (await send(`/v1/admin/${path}`, {
          method: 'GET',
          ...(signal === undefined ? {} : { signal }),
        })) as Answer
      }
      return write(
        send(`/v1/admin/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }) as Promise<Answer>,
      )
    },

    async adminDelete<Answer>(path: string): Promise<Answer> {
      return write(send(`/v1/admin/${path}`, { method: 'DELETE' }) as Promise<Answer>)
    },
  }
}

export type Api = ReturnType<typeof createApi>
