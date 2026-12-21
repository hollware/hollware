import { describe, expect, it } from 'vite-plus/test'

import { SignInError } from '../app/lib/auth.ts'
import { signedInOnly, signInTrouble } from '../app/lib/guard.ts'

function guardOf(token: () => Promise<string | null>) {
  signInTrouble.value = null
  const signIns: string[] = []
  const guard = signedInOnly(
    {
      token,
      signIn: async (returnTo) => {
        signIns.push(returnTo)
      },
    },
    '/admin',
  )
  const told = () => (signInTrouble.value === null ? [] : [signInTrouble.value.message])
  return { guard, told, signIns }
}

const TO = { meta: {}, fullPath: '/reviews?page=2' }

describe('the guard of every page but the callback', () => {
  it('tells what went wrong and stays, without a new sign-in, when the sign-in cannot be renewed just now', async () => {
    const g = guardOf(async () => {
      throw new SignInError('The sign-in could not be renewed. Try again shortly.')
    })

    expect([await g.guard(TO), g.told(), g.signIns]).toEqual([
      false,
      ['The sign-in could not be renewed. Try again shortly.'],
      [],
    ])
  })

  it('signs in again, back to the page asked for, when there is no sign-in', async () => {
    const g = guardOf(async () => null)

    expect([await g.guard(TO), g.told(), g.signIns]).toEqual([false, [], ['/admin/reviews?page=2']])
  })

  it('reports unavailable settings on the first visit', async () => {
    const trouble = new SignInError('Settings unavailable')
    const guard = signedInOnly(
      {
        token: async () => null,
        signIn: async () => {
          throw trouble
        },
      },
      '/admin',
    )
    expect(await guard(TO)).toBe(false)
    expect(signInTrouble.value).toEqual(trouble)
  })

  it('lets a signed-in person and the callback through', async () => {
    const g = guardOf(async () => 'access-1')
    const out = guardOf(async () => null)

    expect([
      await g.guard(TO),
      await out.guard({ meta: { open: true }, fullPath: '/callback' }),
    ]).toEqual([true, true])
  })

  it('lets any other failure through to the router', async () => {
    const g = guardOf(async () => {
      throw new TypeError('Failed to fetch')
    })

    await expect(g.guard(TO)).rejects.toThrow(new TypeError('Failed to fetch'))
  })
})
