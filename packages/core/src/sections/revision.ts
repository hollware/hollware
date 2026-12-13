import { canonicalJson, sha256Hex } from '../contracts/hash.ts'
import { type Section, sectionHash, type SectionSource, splitSections } from './split.ts'

export interface HashedSection extends Section {
  readonly hash: string
}

export async function hashedSections(
  markdown: string,
  parsed: SectionSource,
  split: number,
): Promise<HashedSection[]> {
  const { sections } = splitSections(markdown, parsed, { split })
  return Promise.all(
    sections.map(async (section) => ({ ...section, hash: await sectionHash(section) })),
  )
}

export async function fieldHashes(
  frontmatter: Readonly<Record<string, unknown>>,
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    Object.entries(frontmatter).map(
      async ([field, value]) => [field, await sha256Hex(canonicalJson(value))] as const,
    ),
  )
  return Object.fromEntries(entries)
}
