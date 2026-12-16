import { describe, expect, it } from 'vite-plus/test'

import {
  coverageOf,
  evidenceForm,
  evidenceRequest,
  readAgain,
  refusedForm,
  splitEvidence,
} from '../app/lib/evidence.ts'

const item = (id: string, changes: string[]) => ({
  entry: { id },
  revision: `rev_${id}`,
  changes,
})

const row = (id: string, state: 'current' | 'stale') => ({ id, state })

describe('the evidence of a ChangeSet in the admin', () => {
  it('covers the revision of an entry the ChangeSet creates or edits, and none of one it only moves or takes off', () => {
    expect(
      coverageOf([
        item('ent_a', ['created']),
        item('ent_b', ['edited', 'moved']),
        item('ent_c', ['moved']),
        item('ent_d', ['unpublished']),
      ]),
    ).toEqual([
      { entry: 'ent_a', revision: 'rev_ent_a' },
      { entry: 'ent_b', revision: 'rev_ent_b' },
      { entry: 'ent_c', revision: null },
      { entry: 'ent_d', revision: null },
    ])
  })

  it('shows current evidence apart from stale evidence', () => {
    expect(splitEvidence([row('evd_1', 'stale'), row('evd_2', 'current')])).toEqual({
      current: [row('evd_2', 'current')],
      stale: [row('evd_1', 'stale')],
    })
  })

  it('records what a person found as one finding, and none for no note, at the snapshot and coverage the form opened with', () => {
    const form = evidenceForm('v1.1.abc.2.0', [item('ent_a', ['edited'])])

    expect(
      evidenceRequest(
        { ...form, check: ' links ', verdict: 'fail', note: ' A broken link. ' },
        'chs_1',
        'key-1',
      ),
    ).toEqual({
      idempotencyKey: 'key-1',
      changeset: 'chs_1',
      snapshot: 'v1.1.abc.2.0',
      check: 'links',
      verdict: 'fail',
      findings: [{ severity: 'info', message: 'A broken link.' }],
      coverage: [{ entry: 'ent_a', revision: 'rev_ent_a' }],
    })
    expect(evidenceRequest({ ...form, note: '  ' }, 'chs_1', 'k').findings).toEqual([])
  })

  it('keeps a refused form refused until the ChangeSet is read again, then records at what it holds now', () => {
    const open = evidenceForm('v1.1.abc.2.0', [item('ent_a', ['edited'])])
    const refused = { ...open, note: 'A broken link.', refused: true }
    const now = [{ ...item('ent_a', ['edited']), revision: 'rev_new' }]

    expect(readAgain(refused, 'v1.1.abc.2.0', now)).toEqual(refused)
    expect(readAgain(refused, 'v1.2.def.2.0', now)).toEqual({
      check: 'reviewer',
      verdict: 'pass',
      note: 'A broken link.',
      snapshot: 'v1.2.def.2.0',
      coverage: [{ entry: 'ent_a', revision: 'rev_new' }],
      refused: false,
    })
    expect(readAgain(open, 'v1.2.def.2.0', now)).toEqual(open)
  })

  it('takes what is on the page at once only when it is what the refusal answered, and waits otherwise', () => {
    const form = evidenceForm('v1.1.abc.2.0', [item('ent_a', ['edited'])])
    const shown = [{ ...item('ent_a', ['edited']), revision: 'rev_new' }]
    const after = (answered: string | undefined) => {
      const { snapshot, coverage, refused } = refusedForm(form, answered, 'v1.2.def.2.0', shown)
      return [snapshot, coverage[0]?.revision, refused]
    }

    expect([after('v1.2.def.2.0'), after('v1.3.fed.2.0'), after(undefined)]).toEqual([
      ['v1.2.def.2.0', 'rev_new', false],
      ['v1.1.abc.2.0', 'rev_ent_a', true],
      ['v1.1.abc.2.0', 'rev_ent_a', true],
    ])
  })
})
