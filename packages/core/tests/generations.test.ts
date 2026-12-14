import { describe, expect, it } from 'vite-plus/test'

import { generationHash, type GenerationItem } from '../src/index.ts'

const born: GenerationItem = {
  entry: 'ent_A',
  collection: 'blog',
  locale: 'en',
  born: true,
  place: { slug: 'hello', slugPath: 'hello', parentId: null },
  unpublish: false,
  markdown: '# Hello\n',
}

const unpublished: GenerationItem = {
  entry: 'ent_B',
  collection: 'pages',
  locale: 'en',
  born: false,
  place: null,
  unpublish: true,
  markdown: null,
}

const BOTH = '28ccfe7bc3a1547c2e3c118b315921914e85475321020e48884a9fec83ed440a'

describe('generationHash', () => {
  it('is the SHA-256 of the items as canonical JSON, ordered by entry', async () => {
    expect(await generationHash([born, unpublished])).toBe(BOTH)
    expect(await generationHash([unpublished, born])).toBe(BOTH)
    expect(await generationHash([])).toBe(
      '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
    )
  })

  it('changes with any field of any item', async () => {
    const changes: readonly GenerationItem[] = [
      { ...born, markdown: '# Hello!\n' },
      { ...born, place: { slug: 'hello', slugPath: 'docs/hello', parentId: 'ent_C' } },
      { ...born, born: false },
      { ...born, locale: 'es' },
    ]
    const hashes = await Promise.all(changes.map((item) => generationHash([item, unpublished])))

    expect(new Set([BOTH, ...hashes]).size).toBe(5)
  })

  it('takes the changes of the definition beside the items, ordered by path, with what each replaces', async () => {
    const stable = {
      path: ['contentVersions', 'docs', 'aliases', 'stable'],
      was: '"1.x"',
      value: '"2.x"',
    }
    const deprecated = {
      path: ['contentVersions', 'docs', 'versions', 'docs', 'maintenance'],
      was: '"supported"',
      value: '"deprecated"',
    }
    const WITH = '3046dba3b6acdd15f6d51889f394fdd81c946c8e0b4b8719478ed2c246ff7dc4'

    expect(await generationHash([], [deprecated, stable])).toBe(WITH)
    expect(await generationHash([], [stable, deprecated])).toBe(WITH)
  })
})
