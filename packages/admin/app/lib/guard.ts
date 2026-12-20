import { ref } from 'vue'

import { type Auth, SignInError } from './auth.ts'

export const signInTrouble = ref<{ readonly message: string } | null>(null)

export function signedInOnly(auth: Pick<Auth, 'token' | 'signIn'>, base: string) {
  return async (to: { readonly meta: Record<PropertyKey, unknown>; readonly fullPath: string }) => {
    if (to.meta['open'] === true) return true
    try {
      if ((await auth.token()) !== null) return true
    } catch (error) {
      if (!(error instanceof SignInError)) throw error
      signInTrouble.value = error
      return false
    }
    await auth.signIn(`${base}${to.fullPath}`)
    return false
  }
}
