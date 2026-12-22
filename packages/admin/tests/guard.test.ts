import { readFileSync } from 'node:fs'

import { parseSync, Visitor } from 'vite-plus'
import { describe, expect, it } from 'vite-plus/test'
import { nextTick } from 'vue'

import { SignInError } from '../app/lib/auth.ts'
import { signedInOnly, signInTrouble, tellSignInTrouble } from '../app/lib/guard.ts'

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

  it('shows the person why a page did not open, with a way to load it again', async () => {
    const g = guardOf(async () => {
      throw new SignInError('The sign-in could not be renewed. Try again shortly.')
    })
    const shown: { title: string; actions: readonly { label: string; onClick: () => void }[] }[] =
      []
    const reloads: string[] = []
    const stop = tellSignInTrouble(
      { add: (toast) => shown.push(toast) },
      () => 'Try again',
      () => void reloads.push('reload'),
    )

    await g.guard(TO)
    await nextTick()
    shown[0]?.actions[0]?.onClick()
    stop()

    expect([
      shown.map(({ title, actions }) => [title, actions.map(({ label }) => label)]),
      reloads,
    ]).toEqual([
      [['The sign-in could not be renewed. Try again shortly.', ['Try again']]],
      ['reload'],
    ])
  })

  it('is told by the shell of the admin, which shows its trouble', () => {
    const app = readFileSync(`${import.meta.dirname}/../app/App.vue`, 'utf8')
    const script = /<script setup lang="ts">([\s\S]*?)<\/script>/.exec(app)?.[1] ?? ''
    const called: string[] = []
    new Visitor({
      CallExpression(node) {
        if (node.callee.type === 'Identifier') called.push(node.callee.name)
      },
    }).visit(parseSync('App.ts', script).program)

    expect(called.filter((name) => name === 'tellSignInTrouble')).toEqual(['tellSignInTrouble'])
  })
})
