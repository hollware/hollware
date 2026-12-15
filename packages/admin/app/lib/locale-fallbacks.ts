import type { Output } from './api.ts'

type Definition = Output<'get_structure'>['definition']
export type Chains = Readonly<Record<string, readonly string[]>>

export function chainsToEdit(
  locales: readonly string[],
  defaultLocale: string,
  stored: Chains | undefined,
): Record<string, string[]> {
  return Object.fromEntries(
    locales
      .filter((locale) => locale !== defaultLocale)
      .map((locale) => [locale, [...(stored?.[locale] ?? [])]]),
  )
}

export function chainsToSave(
  locales: readonly string[],
  defaultLocale: string,
  edited: Chains,
): Record<string, string[]> | undefined {
  const kept = locales
    .filter((locale) => locale !== defaultLocale)
    .map((locale): [string, string[]] => [
      locale,
      [...new Set(edited[locale] ?? [])].filter(
        (other) => other !== locale && locales.includes(other),
      ),
    ])
    .filter(([, chain]) => chain.length > 0)
  return kept.length === 0 ? undefined : Object.fromEntries(kept)
}

export function withChains(
  definition: Definition,
  chains: Record<string, string[]> | undefined,
): Definition {
  const { localeFallbacks: _replaced, ...rest } = definition
  return { ...rest, ...(chains === undefined ? {} : { localeFallbacks: chains }) }
}
