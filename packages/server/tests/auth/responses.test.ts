import { describe, expect, it } from 'vite-plus/test'

import { insufficientScope, unauthorized } from '../../src/auth/responses.ts'
import type { TokenRejection } from '../../src/auth/token-check.ts'

async function wire(response: Response) {
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: await response.json(),
  }
}

const REFUSED = {
  status: 401,
  headers: {
    'cache-control': 'no-store',
    'content-type': 'application/json',
    'www-authenticate': 'Bearer realm="hollware", error="invalid_token"',
  },
  body: {
    code: 'unauthorized',
    message: 'The token was not accepted.',
    fix: 'Tokens expire and can be revoked. Create a new personal token with `hollware token create`, or sign in through OAuth again, and send it as "Authorization: Bearer <token>".',
  },
}

describe('unauthorized', () => {
  it('answers a request without a token with the realm alone', async () => {
    expect(await wire(unauthorized())).toEqual({
      status: 401,
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json',
        'www-authenticate': 'Bearer realm="hollware"',
      },
      body: {
        code: 'unauthorized',
        message: 'The request carries no token.',
        fix: 'Send a personal token as "Authorization: Bearer <token>" (create one with `hollware token create`), or sign in through OAuth: the challenge names where.',
      },
    })
  })

  it.each<TokenRejection>(['unknown', 'expired', 'revoked'])(
    'answers a token that was refused as %s with invalid_token, and says no more than for the others',
    async (reason) => {
      expect(await wire(unauthorized(reason))).toEqual(REFUSED)
    },
  )

  it("answers a token whose member's role allows none of its scopes with 403, the reason and the fix", async () => {
    expect(await wire(unauthorized('insufficient_role'))).toEqual({
      status: 403,
      headers: { 'cache-control': 'no-store', 'content-type': 'application/json' },
      body: {
        code: 'insufficient_role',
        message: "The member's role allows none of this token's scopes.",
        fix: 'Give the member a role that allows them, or revoke the token.',
      },
    })
  })
})

describe('insufficientScope', () => {
  it('names the scope that is missing in the challenge and in the body', async () => {
    expect(await wire(insufficientScope(['content:write']))).toEqual({
      status: 403,
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json',
        'www-authenticate':
          'Bearer realm="hollware", error="insufficient_scope", scope="content:write"',
      },
      body: {
        code: 'insufficient_scope',
        message: 'The token lacks a scope this operation requires. Missing: content:write.',
        fix: "Send a token that carries every missing scope: create one with `hollware token create`, or authorize the client again for them. A token only gets the scopes its user's role allows.",
      },
    })
  })

  it('names the protected resource metadata when it is given one', async () => {
    const response = insufficientScope(
      ['content:read'],
      'https://cms.example.com/.well-known/oauth-protected-resource/v1',
    )

    expect(response.headers.get('www-authenticate')).toBe(
      'Bearer realm="hollware", resource_metadata="https://cms.example.com/.well-known/oauth-protected-resource/v1", error="insufficient_scope", scope="content:read"',
    )
  })

  it('names every missing scope, in the order given', async () => {
    expect(
      await wire(insufficientScope(['schema:admin', 'content:write', 'content:publish'])),
    ).toEqual({
      status: 403,
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json',
        'www-authenticate':
          'Bearer realm="hollware", error="insufficient_scope", scope="schema:admin content:write content:publish"',
      },
      body: {
        code: 'insufficient_scope',
        message:
          'The token lacks a scope this operation requires. Missing: schema:admin, content:write, content:publish.',
        fix: "Send a token that carries every missing scope: create one with `hollware token create`, or authorize the client again for them. A token only gets the scopes its user's role allows.",
      },
    })
  })
})
