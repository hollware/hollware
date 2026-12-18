import { computed, ref, type ComputedRef } from 'vue'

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
