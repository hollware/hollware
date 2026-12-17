import { computed, ref, watch, type ComputedRef } from 'vue'

export function usePicked(
  asked: () => string | null,
  described: ComputedRef<readonly string[]>,
): ComputedRef<string | null> {
  const first = ref<string | null>(null)
  watch(
    described,
    ([one]) => {
      first.value ??= one ?? null
    },
    { immediate: true },
  )
  return computed(() => asked() ?? first.value)
}
