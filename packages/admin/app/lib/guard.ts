import { ref, watch } from 'vue'

import { type Auth, SignInError } from './auth.ts'

export const signInTrouble = ref<{ readonly message: string } | null>(null)

export function signedInOnly(auth: Pick<Auth, 'token' | 'signIn'>, base: string) {
  return async (to: { readonly meta: Record<PropertyKey, unknown>; readonly fullPath: string }) => {
    if (to.meta['open'] === true) return true
    try {
      if ((await auth.token()) !== null) return true
      await auth.signIn(`${base}${to.fullPath}`)
    } catch (error) {
      if (!(error instanceof SignInError)) throw error
      signInTrouble.value = error
    }
    return false
  }
}

export function tellSignInTrouble(
  toast: {
    add(shown: {
      readonly title: string
      readonly color: 'error'
      readonly duration: number
      readonly actions: readonly { readonly label: string; readonly onClick: () => void }[]
    }): unknown
  },
  again: () => string,
  reload: () => void,
) {
  return watch(
    signInTrouble,
    (trouble) => {
      if (trouble === null) return
      toast.add({
        title: trouble.message,
        color: 'error',
        duration: 0,
        actions: [{ label: again(), onClick: reload }],
      })
    },
    { immediate: true },
  )
}
