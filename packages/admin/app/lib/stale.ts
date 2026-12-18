import { ref } from 'vue'

export const filesGone = ref(0)

export const RELOADED = 'hollware.reloadedAt'
const AT_MOST_EVERY = 10_000

export function isStaleFile(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /dynamically imported module|Importing a module script failed|Unable to preload/i.test(
    message,
  )
}

export function failedAs(error: unknown, gone: () => void, otherwise: () => void): void {
  if (isStaleFile(error)) gone()
  else otherwise()
}

export function loadAgainOnce(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  now: number,
  load: () => void,
): boolean {
  let last = 0
  try {
    last = Number(storage?.getItem(RELOADED) ?? 0)
  } catch {
    last = 0
  }
  if (now - last < AT_MOST_EVERY) return false
  try {
    storage?.setItem(RELOADED, String(now))
    if (storage?.getItem(RELOADED) !== String(now)) return false
  } catch {
    return false
  }
  load()
  return true
}

export function sessionStore(): Storage | undefined {
  try {
    return globalThis.sessionStorage
  } catch {
    return undefined
  }
}
