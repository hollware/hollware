import { describe, expect, it } from 'vite-plus/test'

import { emptyGrantForm, grantRequest, usageOf } from '../app/lib/grants.ts'

describe('the grant a person issues from the admin', () => {
  it('sends the lists split at commas, the budget as numbers and the expiry from the hours', () => {
    expect(
      grantRequest(
        {
          ...emptyGrantForm('usr_1'),
          intent: '  Translate the guides  ',
          collections: 'guides, docs,',
          paths: '/guides/es',
          hours: 168,
          revisions: '20',
        },
        new Date('2026-12-15T10:00:00.000Z'),
      ),
    ).toEqual({
      agent: 'usr_1',
      intent: 'Translate the guides',
      collections: ['guides', 'docs'],
      paths: ['/guides/es'],
      expiresAt: '2026-12-22T10:00:00.000Z',
      budget: { operations: null, revisions: 20, bytes: null },
    })
  })

  it('leaves collections, paths and every count out when they are empty', () => {
    expect(grantRequest(emptyGrantForm('usr_1'), new Date('2026-12-15T10:00:00.000Z'))).toEqual({
      agent: 'usr_1',
      intent: '',
      collections: null,
      paths: null,
      expiresAt: '2026-12-16T10:00:00.000Z',
      budget: { operations: null, revisions: null, bytes: null },
    })
  })

  it('shows what a grant used, out of its limit when it has one', () => {
    expect([usageOf({ used: 3, limit: 10 }), usageOf({ used: 7, limit: null })]).toEqual([
      '3 / 10',
      '7',
    ])
  })
})
