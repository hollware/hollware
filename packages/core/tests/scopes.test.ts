import { describe, expect, it } from 'vite-plus/test'

import {
  AGENT_DEFAULT_SCOPES,
  AGENT_SCOPE_CEILING,
  isScope,
  SCOPES,
  withImplied,
} from '../src/scopes.ts'

describe('scopes', () => {
  it('are the four scopes of the design, that of owners, the two of reviews and the fine scopes of each primitive', () => {
    expect(SCOPES).toEqual([
      'content:read',
      'content:write',
      'content:publish',
      'schema:admin',
      'site:owner',
      'review:read',
      'review:comment',
      'entries:write',
      'changesets:write',
      'menus:manage',
      'layouts:manage',
      'media:write',
      'versions:manage',
      'analytics:manage',
      'webhooks:manage',
    ])
  })

  it('isScope accepts each of them and nothing else', () => {
    expect(SCOPES.filter((scope) => isScope(scope))).toEqual(SCOPES)
    for (const value of ['content', 'content:*', 'Content:read', 'content:read ', 'admin', '']) {
      expect(isScope(value)).toBe(false)
    }
    expect(
      [1, null, undefined, ['content:read'], { scope: 'content:read' }].filter(isScope),
    ).toEqual([])
  })

  it('reads reviews with content:read and comments on them with content:write, as tokens of 1.0 did', () => {
    expect(withImplied(['content:read'])).toEqual(['content:read', 'review:read'])
    expect(withImplied(['content:publish'])).toEqual(['content:publish'])
    expect(withImplied(['review:comment'])).toEqual(['review:comment'])
  })

  it('writes entries, changesets, menus, layouts and media with content:write, and manages versions, analytics and webhooks with schema:admin, as tokens before the fine scopes did', () => {
    expect(withImplied(['content:write'])).toEqual([
      'content:write',
      'review:comment',
      'entries:write',
      'changesets:write',
      'menus:manage',
      'layouts:manage',
      'media:write',
    ])
    expect(withImplied(['schema:admin'])).toEqual([
      'schema:admin',
      'versions:manage',
      'analytics:manage',
      'webhooks:manage',
    ])
    expect(withImplied(['menus:manage'])).toEqual(['menus:manage'])
  })

  it('lets an agent ask for no more than an author has, and read and comment by default', () => {
    expect(AGENT_SCOPE_CEILING).toEqual([
      'content:read',
      'content:write',
      'review:read',
      'review:comment',
      'entries:write',
      'changesets:write',
      'menus:manage',
      'layouts:manage',
      'media:write',
    ])
    expect(AGENT_DEFAULT_SCOPES).toEqual(['content:read', 'review:read', 'review:comment'])
  })
})
