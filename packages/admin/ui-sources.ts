import { readFileSync } from 'node:fs'

const EXCLUDED = /@source not '\.\/node_modules\/\.nuxt-ui\/ui\/\{([^}]*)\}\.ts';/
const COMPONENT = /@nuxt\/ui\/dist\/runtime\/(?:vue\/)?components\/([A-Za-z]+)\.vue/

export function excludedThemes(css: string): readonly string[] {
  return (EXCLUDED.exec(css)?.[1] ?? '').split(',').filter((name) => name !== '')
}

export function themeOf(id: string): string | undefined {
  return COMPONENT.exec(id)?.[1]
    ?.replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
}

export function excludedInUse(ids: Iterable<string>, excluded: readonly string[]): string[] {
  const used = new Set<string>()
  for (const id of ids) {
    const theme = themeOf(id)
    if (theme !== undefined && excluded.includes(theme)) used.add(theme)
  }
  return [...used].sort()
}

interface Chunk {
  readonly type: string
  readonly moduleIds?: readonly string[]
}

export function uiSources(cssFile: string) {
  return {
    name: 'hollware-ui-sources',
    apply: 'build' as const,
    generateBundle(
      this: { error(message: string): never },
      _options: unknown,
      bundle: Record<string, Chunk>,
    ) {
      const ids = Object.values(bundle).flatMap((chunk) => chunk.moduleIds ?? [])
      const used = excludedInUse(ids, excludedThemes(readFileSync(cssFile, 'utf8')))
      if (used.length > 0) {
        this.error(
          `${cssFile} keeps Tailwind from the themes of ${used.join(', ')}, which the admin bundles: remove them from its @source not`,
        )
      }
    },
  }
}
