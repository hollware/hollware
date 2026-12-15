import { describe, expect, it } from 'vite-plus/test'

import { claimedModel } from '../app/lib/activity.ts'

describe('the model a receipt shows', () => {
  it('names the model its client claimed, with the issuer of that claim', () => {
    expect(
      claimedModel([
        { type: 'model', name: 'claude-opus', version: '5.5', issuer: 'oauth:cli_01' },
      ]),
    ).toEqual({ model: 'claude-opus 5.5', issuer: 'oauth:cli_01' })
  })

  it('shows no model when the client claimed none', () => {
    expect(claimedModel([])).toBeNull()
  })
})
