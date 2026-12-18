import { computed, ref, shallowRef, watch, type ComputedRef } from 'vue'

export function useKept(current: () => readonly string[]): {
  readonly shown: ComputedRef<readonly string[]>
  readonly typing: (name: string, on: boolean) => void
} {
  const typed = ref<readonly string[]>([])
  const shown = computed(() => [...new Set([...current(), ...typed.value])])
  function typing(name: string, on: boolean) {
    const others = typed.value.filter((one) => one !== name)
    typed.value = on ? [...others, name] : others
  }
  return { shown, typing }
}

export function useTypedOver<Stored>(
  read: () => Stored | undefined,
  differs: (stored: Stored) => boolean,
): ComputedRef<boolean> {
  const last = shallowRef<Stored | undefined>()
  watch(
    read,
    (now) => {
      if (now !== undefined) last.value = now
    },
    { immediate: true },
  )
  return computed(() => {
    const now = read()
    const stored = now === undefined ? last.value : now
    return stored !== undefined && differs(stored)
  })
}
