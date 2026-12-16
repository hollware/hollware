import type { Output } from './api.ts'

export type GrantRow = Output<'list_grants'>['grants'][number]

export type GrantCount = GrantRow['usage']['revisions']

export interface GrantForm {
  readonly agent: string
  readonly intent: string
  readonly hours: number
  readonly operations: string
  readonly revisions: string
  readonly bytes: string
}

export interface GrantRequest {
  readonly agent: string
  readonly intent: string
  readonly expiresAt: string
  readonly budget: {
    readonly operations: number | null
    readonly revisions: number | null
    readonly bytes: number | null
  }
}

const HOUR_MS = 3_600_000

export const GRANT_HOURS = [1, 24, 24 * 7, 24 * 30] as const

export function emptyGrantForm(agent = ''): GrantForm {
  return {
    agent,
    intent: '',
    hours: 24,
    operations: '',
    revisions: '',
    bytes: '',
  }
}

function countOf(text: string): number | null {
  const trimmed = text.trim()
  return trimmed === '' ? null : Number(trimmed)
}

export function grantRequest(form: GrantForm, now: Date): GrantRequest {
  return {
    agent: form.agent,
    intent: form.intent.trim(),
    expiresAt: new Date(now.getTime() + form.hours * HOUR_MS).toISOString(),
    budget: {
      operations: countOf(form.operations),
      revisions: countOf(form.revisions),
      bytes: countOf(form.bytes),
    },
  }
}

export function usageOf(count: GrantCount): string {
  return count.limit === null ? String(count.used) : `${count.used} / ${count.limit}`
}
