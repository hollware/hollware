import { describe, expect, it } from 'vite-plus/test'

import { appRows, revocable, type AccountApp } from '../app/lib/account.ts'

const app = (grantId: string, admin: boolean | null): AccountApp => ({
  grantId,
  name: grantId,
  scopes: ['content:read'],
  site: 'blog',
  createdAt: '2026-12-21T00:00:00.000Z',
  admin,
})

describe('the apps of the account page', () => {
  it('puts the admin first, keeps one row of it, and lets only a classified app be revoked', () => {
    const rows = appRows([
      app('pending', null),
      app('third', false),
      app('admin-1', true),
      app('admin-2', true),
    ])

    expect(rows.map((row) => [row.id, row.kind, revocable(row)])).toEqual([
      ['admin', 'admin', false],
      ['pending', 'unclassified', false],
      ['third', 'app', true],
    ])
  })
})
