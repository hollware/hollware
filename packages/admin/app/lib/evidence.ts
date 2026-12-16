import type { Output } from './api.ts'

export type EvidenceRow = NonNullable<Output<'list_evidence'>['evidence']>[number]

export interface HeldItem {
  readonly entry: { readonly id: string }
  readonly revision: string
  readonly changes: readonly string[]
}

export interface CoveredItem {
  readonly entry: string
  readonly revision: string | null
}

export function coverageOf(items: readonly HeldItem[]): CoveredItem[] {
  return items.map((item) => ({
    entry: item.entry.id,
    revision:
      item.changes.includes('created') || item.changes.includes('edited') ? item.revision : null,
  }))
}

export function splitEvidence<Row extends { readonly state: EvidenceRow['state'] }>(
  rows: readonly Row[],
): { readonly current: Row[]; readonly stale: Row[] } {
  return {
    current: rows.filter((row) => row.state === 'current'),
    stale: rows.filter((row) => row.state === 'stale'),
  }
}

export interface EvidenceForm {
  readonly check: string
  readonly verdict: EvidenceRow['verdict']
  readonly note: string
  readonly snapshot: string
  readonly coverage: readonly CoveredItem[]
  readonly refused: boolean
}

export function evidenceForm(snapshot: string, items: readonly HeldItem[]): EvidenceForm {
  return {
    check: 'reviewer',
    verdict: 'pass',
    note: '',
    snapshot,
    coverage: coverageOf(items),
    refused: false,
  }
}

export function readAgain(
  form: EvidenceForm,
  snapshot: string,
  items: readonly HeldItem[],
): EvidenceForm {
  return form.refused && form.snapshot !== snapshot
    ? { ...form, snapshot, coverage: coverageOf(items), refused: false }
    : form
}

export function refusedForm(
  form: EvidenceForm,
  answered: string | undefined,
  snapshot: string,
  items: readonly HeldItem[],
): EvidenceForm {
  const refused = { ...form, refused: true }
  return answered === snapshot ? readAgain(refused, snapshot, items) : refused
}

export function evidenceRequest(form: EvidenceForm, changeset: string, key: string) {
  const note = form.note.trim()
  return {
    idempotencyKey: key,
    changeset,
    snapshot: form.snapshot,
    check: form.check.trim(),
    verdict: form.verdict,
    findings: note === '' ? [] : [{ severity: 'info' as const, message: note }],
    coverage: [...form.coverage],
  }
}
