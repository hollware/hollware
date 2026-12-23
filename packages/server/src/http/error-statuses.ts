import { Transient } from '../ports.ts'
import type { ErrorCode } from '@hollware/core'

export const ERROR_STATUSES = {
  invalid_input: 400,
  unknown_collection: 404,
  unknown_locale: 404,
  unknown_section: 404,
  unknown_content_version: 404,
  invalid_preview: 400,
  insufficient_scope: 403,
  insufficient_role: 403,
  unauthorized: 401,
  conflict: 409,
  archived: 409,
  limit_reached: 409,
  over_budget: 403,
  rate_limited: 429,
  output_too_large: 422,
  timeout: 504,
  unavailable: 503,
  internal: 500,
} as const satisfies Record<ErrorCode, number>

export const retryAfter = (error: unknown): Record<string, string> =>
  error instanceof Transient ? { 'retry-after': '60' } : {}
