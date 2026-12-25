import { describe, expect, it, onTestFinished, vi } from 'vite-plus/test'

import { en } from '../app/i18n/en.ts'
import { createAuth, SignInError } from '../app/lib/auth.ts'

const CONFIG = {
  issuer: 'https://cms.example.com',
  clientId: 'admin-client-id1',
  redirectUri: 'https://cms.example.com/admin/callback',
  resource: 'https://cms.example.com/v1',
  scope: 'content:read content:write content:publish schema:admin',
}

function world(
  tokenAnswers: (Response | Error)[] = [],
  configs: Response[] = [],
  pause: () => Promise<void> = async () => {},
) {
  const storage = new Map<string, string>()
  const posts: URLSearchParams[] = []
  const visited: string[] = []
  const signOuts: RequestInit[] = []
  const waits: number[] = []
  let now = 1_000_000
  const open = () =>
    createAuth({
      text: () => en.auth,
      fetch: async (input, init) => {
        const target =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (target === '/admin/config.json') return configs.shift() ?? Response.json(CONFIG)
        if (target === '/oauth/token') {
          posts.push(init?.body instanceof URLSearchParams ? init.body : new URLSearchParams())
          const answer = tokenAnswers.shift() ?? new Response(null, { status: 400 })
          if (answer instanceof Error) throw answer
          return answer
        }
        if (target === '/authorize/signout') {
          signOuts.push(init ?? {})
          return Response.json({ ok: true })
        }
        throw new Error(`unexpected fetch of ${target}`)
      },
      navigate: (url) => void visited.push(url),
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => void storage.set(key, `${value}`),
        removeItem: (key) => void storage.delete(key),
      },
      now: () => now,
      wait: async (ms) => {
        waits.push(ms)
        await pause()
      },
    })
  return {
    auth: open(),
    open,
    storage,
    posts,
    visited,
    signOuts,
    waits,
    later: (ms: number) => {
      now += ms
    },
  }
}

const RFC_7636_OCTETS = new Uint8Array([
  116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77, 105,
  214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121,
])

const tokens = (access: string, refresh = 'refresh-1') =>
  Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600 })

async function signedIn(w: ReturnType<typeof world>) {
  await w.auth.signIn('/admin/reviews')
  const sent = new URL(w.visited.at(-1) ?? '', CONFIG.issuer)
  const callback = new URL(
    `${CONFIG.redirectUri}?code=code-1&state=${sent.searchParams.get('state') ?? ''}`,
  )
  return { sent, back: await w.auth.complete(callback) }
}

describe('the sign-in of the admin', () => {
  it('goes to /authorize as the admin, with a state and an S256 challenge', async () => {
    let draws = 0
    const random = vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
      draws += 1
      if (array instanceof Uint8Array && draws <= 2) {
        array.set(RFC_7636_OCTETS.slice(0, array.length))
      }
      return array
    })
    onTestFinished(() => random.mockRestore())
    const w = world([tokens('access-1')])

    const { sent, back } = await signedIn(w)

    expect(sent.pathname).toBe('/authorize')
    expect(Object.fromEntries(sent.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CONFIG.clientId,
      redirect_uri: CONFIG.redirectUri,
      scope: CONFIG.scope,
      resource: CONFIG.resource,
      code_challenge_method: 'S256',
    })
    const [post] = w.posts
    expect(post?.get('grant_type')).toBe('authorization_code')
    expect(post?.get('code_verifier')).toBe('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')
    expect(sent.searchParams.get('code_challenge')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    )
    expect(back).toBe('/admin/reviews')
    expect(await w.auth.token()).toBe('access-1')
    expect(w.storage.size).toBe(0)
  })

  it('names no site until the person switches to one, and then that site at every sign-in', async () => {
    const w = world([tokens('access-1'), tokens('access-2')])
    await signedIn(w)

    await w.auth.switchSite('docs', '/admin/')
    const switched = new URL(w.visited.at(-1) ?? '', CONFIG.issuer)
    const there = w.open()
    await there.complete(
      new URL(
        `${CONFIG.redirectUri}?code=code-2&state=${switched.searchParams.get('state') ?? ''}`,
      ),
    )
    await there.signIn('/admin/')
    const again = new URL(w.visited.at(-1) ?? '', CONFIG.issuer)

    expect(new URL(w.visited[0] ?? '', CONFIG.issuer).searchParams.has('site')).toBe(false)
    expect(switched.searchParams.get('site')).toBe('docs')
    expect(again.searchParams.get('site')).toBe('docs')
  })

  it('keeps no site from a sign-in started before the admin named one', async () => {
    const w = world([tokens('access-1')])
    w.storage.set(
      'hollware:sign-in',
      JSON.stringify({ verifier: 'verifier-1', state: 'state-1', returnTo: '/admin/reviews' }),
    )

    const back = await w.auth.complete(new URL(`${CONFIG.redirectUri}?code=code-1&state=state-1`))
    await w.auth.signIn('/admin/')

    expect(back).toBe('/admin/reviews')
    expect(w.storage.has('hollware:site')).toBe(false)
    expect(new URL(w.visited.at(-1) ?? '', CONFIG.issuer).searchParams.has('site')).toBe(false)
  })

  it('refuses a callback whose state is not the one it sent, and uses a sign-in once', async () => {
    const w = world([tokens('access-1')])
    await w.auth.signIn('/admin/')

    await expect(
      w.auth.complete(new URL(`${CONFIG.redirectUri}?code=code-1&state=forged`)),
    ).rejects.toBeInstanceOf(SignInError)
    await expect(
      w.auth.complete(new URL(`${CONFIG.redirectUri}?code=code-1&state=forged`)),
    ).rejects.toThrow('did not come back as it left')
    expect(w.posts).toEqual([])
  })

  it('says to wait a minute when the token endpoint limits this address, instead of a refusal', async () => {
    const w = world([new Response(null, { status: 429 })])

    await expect(signedIn(w)).rejects.toThrow(
      'Too many sign-ins from this address in the last minute. Wait a minute, then sign in again.',
    )
  })

  it('renews the token a minute before it expires, and forgets one that cannot be renewed', async () => {
    const w = world([tokens('access-1'), tokens('access-2', 'refresh-2')])
    await signedIn(w)

    w.later(3600_000 - 61_000)
    expect(await w.auth.token()).toBe('access-1')
    w.later(2_000)
    expect(await w.auth.token()).toBe('access-2')
    expect(w.posts.at(-1)?.get('refresh_token')).toBe('refresh-1')
    w.later(3600_000)
    expect(await w.auth.token()).toBeNull()
  })

  it.each([
    ['0', 0],
    ['Thu, 01 Jan 1970 01:17:00 GMT', 20000],
    ['bad', 1000],
  ] as const)('honors Retry-After %s on renewal', async (after, delay) => {
    const w = world([
      tokens('access-1'),
      new Response(null, { status: 503, headers: { 'retry-after': after } }),
      tokens('access-2'),
    ])
    await signedIn(w)
    w.later(3600_000)
    await w.auth.token()
    expect(w.waits).toEqual([delay])
  })

  it.each(['switch', 'out'])(
    'cancels a queued renewal on %s without waiting for the timer',
    async (action) => {
      const gate = Promise.withResolvers<void>()
      const waiting = Promise.withResolvers<void>()
      const w = world(
        [tokens('access-1'), new Response(null, { status: 503 }), tokens('access-2')],
        [],
        async () => {
          waiting.resolve()
          await gate.promise
        },
      )
      await signedIn(w)
      w.later(3600_000)
      let settled = false
      const asked = w.auth
        .token()
        .catch((error: unknown) => error)
        .finally(() => {
          settled = true
        })
      await waiting.promise
      const leaving = action === 'out' ? w.auth.signOut() : w.auth.switchSite('docs', '/admin/')
      try {
        await vi.waitFor(() => expect([w.visited.length, settled]).toEqual([2, true]))
      } finally {
        gate.resolve()
      }
      await leaving
      expect(await asked).toEqual(new SignInError(en.auth.unavailable))
      expect(w.posts.map((body) => body.get('grant_type'))).toEqual(
        action === 'out'
          ? ['authorization_code', 'refresh_token', null]
          : ['authorization_code', 'refresh_token'],
      )
      if (action === 'switch') expect(await w.auth.token()).toBe('access-2')
    },
  )

  it.each([new TypeError('offline'), new Response('invalid')])(
    'can retry after the renewal response fails %s',
    async (failure) => {
      const w = world([
        tokens('access-1'),
        new Response(null, { status: 503 }),
        failure,
        tokens('access-2'),
      ])
      await signedIn(w)
      w.later(3600_000)
      await expect(w.auth.token()).rejects.toThrow(new SignInError(en.auth.unavailable))
      expect(await w.auth.token()).toBe('access-2')
    },
  )

  it('waits as long as the server asks, at most thirty seconds, before it tries to renew the sign-in once more', async () => {
    const busy = (after: string) =>
      Response.json(
        { error: 'temporarily_unavailable' },
        { status: 503, headers: { 'retry-after': after } },
      )
    const released: (() => void)[] = []
    const w = world(
      [
        tokens('access-1'),
        busy('5'),
        tokens('access-2', 'refresh-2'),
        busy('45'),
        tokens('access-3'),
      ],
      [],
      () => new Promise<void>((resolve) => void released.push(resolve)),
    )
    await signedIn(w)
    w.later(3600_000)

    const renewing = w.auth.token()
    await vi.waitFor(() => expect(w.waits).toEqual([5000]))
    const before = w.posts.length
    released.shift()?.()
    const renewed = await renewing
    w.later(3600_000)
    const again = w.auth.token()
    await vi.waitFor(() => expect(w.waits).toEqual([5000, 30000]))

    expect([before, renewed, w.posts.length]).toEqual([2, 'access-2', 4])
    released.shift()?.()
    expect(await again).toBe('access-3')
    expect(Object.fromEntries(w.posts.at(-1) ?? [])).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-2',
      client_id: CONFIG.clientId,
      resource: CONFIG.resource,
    })
  })

  it.each([
    ['503 then 500', 503, 500],
    ['502 then 504', 502, 504],
  ])(
    'keeps the sign-in for the next call when the server fails to renew it twice, %s',
    async (_, first, second) => {
      const w = world([
        tokens('access-1'),
        new Response(null, { status: first }),
        new Response(null, { status: second }),
        tokens('access-2', 'refresh-2'),
      ])
      await signedIn(w)
      const visited = [...w.visited]
      w.later(3600_000)

      const failed = await w.auth.token().catch((error: unknown) => error)
      const next = await w.auth.token()

      expect(failed).toEqual(
        new SignInError('The sign-in could not be renewed. Try again shortly.'),
      )
      expect([next, w.waits, w.posts.at(-1)?.get('refresh_token')]).toEqual([
        'access-2',
        [1000],
        'refresh-1',
      ])
      expect(w.visited).toEqual(visited)
    },
  )

  it('sends the one-time code of a sign-in once, though the server cannot answer it just now', async () => {
    const w = world([new Response(null, { status: 503, headers: { 'retry-after': '5' } })])
    await w.auth.signIn('/admin/reviews')
    const sent = new URL(w.visited.at(-1) ?? '', CONFIG.issuer)

    const failed = await w.auth
      .complete(
        new URL(`${CONFIG.redirectUri}?code=code-1&state=${sent.searchParams.get('state') ?? ''}`),
      )
      .catch((error: unknown) => error)

    expect([failed, w.posts.length, w.waits]).toEqual([
      new SignInError('The sign-in was refused. Sign in again.'),
      1,
      [],
    ])
  })

  it('renews the token once for the calls that ask for it together', async () => {
    const w = world([tokens('access-1'), tokens('access-2', 'refresh-2')])
    await signedIn(w)
    w.later(3600_000)

    const asked = await Promise.all([w.auth.token(), w.auth.token(), w.auth.token()])

    expect(asked).toEqual(['access-2', 'access-2', 'access-2'])
    expect(w.posts.length).toBe(2)
    w.later(3600_000)
    expect(await w.auth.token()).toBeNull()
    expect(w.posts.at(-1)?.get('refresh_token')).toBe('refresh-2')
  })

  it('stays signed out when a renewal ends after the token was forgotten', async () => {
    const w = world([tokens('access-1'), tokens('access-2', 'refresh-2')])
    await signedIn(w)
    w.later(3600_000)

    const asked = w.auth.token()
    w.auth.forget()

    expect([await asked, await w.auth.token()]).toEqual([null, null])
  })

  it('works on in its site when the person cancels the switch, to keep what they wrote', async () => {
    const w = world([tokens('access-1')])
    await signedIn(w)

    await w.auth.switchSite('docs', '/admin/')
    const token = await w.auth.token()
    await w.auth.signIn('/admin/entries/1')
    const back = new URL(w.visited.at(-1) ?? '', CONFIG.issuer)

    expect(token).toBe('access-1')
    expect([back.pathname, back.searchParams.has('site')]).toEqual(['/authorize', false])
  })

  it('signs out once the person asks, whatever they choose meanwhile', async () => {
    const w = world([tokens('access-1'), new Response(null)])
    await signedIn(w)

    await Promise.all([w.auth.signOut(), w.auth.switchSite('docs', '/admin/'), w.auth.signOut()])

    expect(w.visited.slice(1)).toEqual(['/signin?return_to=%2Fadmin%2F'])
    expect(w.signOuts).toHaveLength(1)
  })

  it('goes to sign in once for the calls that ask for it together', async () => {
    const w = world()

    await Promise.all([w.auth.signIn('/admin/reviews'), w.auth.signIn('/admin/entries/1')])

    expect(w.visited).toHaveLength(1)
    expect(JSON.parse(w.storage.get('hollware:sign-in') ?? '{}')).toMatchObject({
      returnTo: '/admin/reviews',
    })
  })

  it('signs out for good when the renewal under way fails, with the token it had', async () => {
    const w = world([
      tokens('access-1'),
      new Response(null, { status: 400 }),
      new Response(null),
      new Response(null),
    ])
    await signedIn(w)
    w.later(3600_000)
    const call = w.auth.token().then(async (token) => {
      if (token === null) await w.auth.signIn('/admin/reviews')
    })

    await Promise.all([call, w.auth.signOut()])

    expect(w.posts.at(-1)?.get('token')).toBe('refresh-1')
    expect(w.visited.filter((url) => !url.startsWith('/authorize?'))).toEqual([
      '/signin?return_to=%2Fadmin%2F',
    ])
    expect(w.visited.at(-1)).toBe('/signin?return_to=%2Fadmin%2F')
  })

  it.each([
    ['the network', new Error('offline')],
    ['the limit of sign-ins', new Response(null, { status: 429 })],
  ])('signs out for good when %s fails the renewal under way', async (_, failure) => {
    const w = world([tokens('access-1'), failure, new Response(null)])
    await signedIn(w)
    w.later(3600_000)

    const [asked] = await Promise.allSettled([w.auth.token(), w.auth.signOut()])

    expect(asked.status).toBe('rejected')
    expect(w.posts.at(-1)?.get('token')).toBe('refresh-1')
    expect(w.signOuts).toHaveLength(1)
    expect(w.visited.at(-1)).toBe('/signin?return_to=%2Fadmin%2F')
  })

  it('gives no token from the moment the person signs out', async () => {
    const w = world([tokens('access-1'), tokens('access-2', 'refresh-2'), new Response(null)])
    await signedIn(w)
    const kept = w.auth.signOut()
    const late = await w.auth.token()
    await kept
    const other = world([tokens('access-1'), tokens('access-2', 'refresh-2'), new Response(null)])
    await signedIn(other)
    other.later(3600_000)
    const renewed = other.auth.token()
    const out = other.auth.signOut()

    expect([late, await renewed, await other.auth.token()]).toEqual([null, null, null])
    await out
    expect(other.posts.at(-1)?.get('token')).toBe('refresh-2')
  })

  it('goes where the person last said, whatever sign-in had begun', async () => {
    const out = world()
    await Promise.all([out.auth.signIn('/admin/reviews'), out.auth.signOut()])
    const switched = world()
    await Promise.all([
      switched.auth.signIn('/admin/reviews'),
      switched.auth.switchSite('docs', '/admin/'),
      switched.auth.signIn('/admin/reviews'),
    ])

    expect(out.visited).toEqual(['/signin?return_to=%2Fadmin%2F'])
    expect(switched.visited).toHaveLength(1)
    expect(JSON.parse(switched.storage.get('hollware:sign-in') ?? '{}')).toMatchObject({
      returnTo: '/admin/',
    })
  })

  it('can reload malformed settings after showing the sign-in failure', async () => {
    const w = world([], [new Response('bad')])
    await expect(w.auth.signIn('/admin/')).rejects.toEqual(new SignInError(en.auth.unavailable))
    await w.auth.signIn('/admin/')
    expect(w.visited.length).toBe(1)
  })

  it('signs in as before when a switch of site could not read the settings', async () => {
    const w = world([], [new Response(null, { status: 503 })])

    await expect(w.auth.switchSite('docs', '/admin/')).rejects.toThrow('503')
    await w.auth.signIn('/admin/reviews')

    expect(w.visited).toHaveLength(1)
  })

  it('signs out: revokes the refresh token, ends the session of the cookie, lands on sign-in', async () => {
    const w = world([tokens('access-1')])
    await signedIn(w)

    await w.auth.signOut()

    expect(Object.fromEntries(w.posts.at(-1) ?? [])).toEqual({
      token: 'refresh-1',
      token_type_hint: 'refresh_token',
      client_id: CONFIG.clientId,
    })
    expect(w.signOuts).toEqual([{ method: 'POST', credentials: 'same-origin' }])
    expect(w.visited.at(-1)).toBe('/signin?return_to=%2Fadmin%2F')
    expect(await w.auth.token()).toBeNull()
  })
})
