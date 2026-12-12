import { describe, expect, it } from 'vite-plus/test'
import { makePreviewSession, verifyPreviewSession } from '../src/preview.ts'

const SECRET = 's'.repeat(32)
const SITE = 'playground'
const NOW = new Date(1_760_000_000_000)

const SESSION =
  'hw_pvs_eyJzIjoicGxheWdyb3VuZCIsImMiOiJjaHNfMDEiLCJnIjo0LCJvIjoiaHR0cHM6Ly9leGFtcGxlLmNvbSIsIngiOjE3NjAwMDM2MDB9.ndu2FFln9DrWIDjFzIiIjAKNT8Lj4TqeBKfjKwUwwx8'

const ENTRY_SESSION =
  'hw_pvs_eyJzIjoicGxheWdyb3VuZCIsImUiOiJlbnRfMDEiLCJvIjoiaHR0cHM6Ly9leGFtcGxlLmNvbSIsIngiOjE3NjAwMDM2MDB9.hLU_2D3blntrFVijvYOllxQqVdkscXDkx6UJLj4aUmY'

const session = (value: string, at = NOW, site = SITE, secret: string | null = SECRET) =>
  verifyPreviewSession({ secret: secret ?? undefined, site, session: value, now: at })

describe('preview sessions of a ChangeSet', () => {
  it('are made under a key of their own: HKDF of the secret, for the site, and an hour', async () => {
    expect(
      await makePreviewSession({
        secret: SECRET,
        site: SITE,
        target: { changeset: 'chs_01', generation: 4 },
        origin: 'https://example.com',
        now: NOW,
      }),
    ).toEqual({ session: SESSION, expiresAt: '2025-10-09T09:53:20.000Z' })
  })

  it('name their ChangeSet, generation and origin until the second they expire', async () => {
    expect(await session(SESSION, new Date(1_760_003_599_000))).toEqual({
      ok: true,
      target: { changeset: 'chs_01', generation: 4 },
      origin: 'https://example.com',
      expiresAt: '2025-10-09T09:53:20.000Z',
    })
    expect(await session(SESSION, new Date(1_760_003_600_000))).toEqual({
      ok: false,
      reason: 'expired',
    })
  })

  it('are refused for another site or under another secret', async () => {
    expect(await session(SESSION, NOW, 'other')).toEqual({ ok: false, reason: 'signature' })
    expect(await session(SESSION, NOW, SITE, 't'.repeat(32))).toEqual({
      ok: false,
      reason: 'signature',
    })
  })

  it('are refused when the payload or the signature is changed', async () => {
    const [head = '', signature = ''] = SESSION.split('.')
    const [otherHead = ''] = ENTRY_SESSION.split('.')
    const flipped = `${signature.slice(0, -2)}${signature.endsWith('AA') ? 'BB' : 'AA'}`

    expect(await session(`${otherHead}.${signature}`)).toEqual({ ok: false, reason: 'signature' })
    expect(await session(`${head}.${flipped}`)).toEqual({ ok: false, reason: 'signature' })
  })

  it('are refused when they are not sessions', async () => {
    const verdicts = await Promise.all(
      [
        '',
        'hw_pvs_',
        'hw_pvs_abc',
        'hw_pvs_a.b.c',
        `${SESSION}.x`,
        SESSION.slice(7),
        'hw_pvs_!!.??',
      ].map(async (value) => (await session(value)).ok),
    )
    expect(verdicts).toEqual([false, false, false, false, false, false, false])
    expect(await session('hw_pvs_abc')).toEqual({ ok: false, reason: 'malformed' })
  })

  it('are neither made nor accepted without a secret of 32 characters', async () => {
    expect(await session(SESSION, NOW, SITE, null)).toEqual({ ok: false, reason: 'no_secret' })
    expect(await session(SESSION, NOW, SITE, 's'.repeat(31))).toEqual({
      ok: false,
      reason: 'no_secret',
    })
    await expect(
      makePreviewSession({
        secret: 's'.repeat(31),
        site: SITE,
        target: { entry: 'ent_01' },
        origin: 'https://example.com',
        now: NOW,
      }),
    ).rejects.toThrow('HOLLWARE_SECRET must be at least 32 characters.')
  })
})

describe('preview sessions of the draft of an entry', () => {
  it('name the entry, and no ChangeSet', async () => {
    expect(
      await makePreviewSession({
        secret: SECRET,
        site: SITE,
        target: { entry: 'ent_01' },
        origin: 'https://example.com',
        now: NOW,
      }),
    ).toEqual({ session: ENTRY_SESSION, expiresAt: '2025-10-09T09:53:20.000Z' })
    expect(await session(ENTRY_SESSION)).toEqual({
      ok: true,
      target: { entry: 'ent_01' },
      origin: 'https://example.com',
      expiresAt: '2025-10-09T09:53:20.000Z',
    })
  })
})
