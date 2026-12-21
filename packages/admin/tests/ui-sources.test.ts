import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { excludedInUse, excludedThemes, themeOf, uiSources } from '../ui-sources.ts'

const UI = '/w/node_modules/.pnpm/@nuxt+ui@4.13.3/node_modules/@nuxt/ui/dist/runtime'
const CSS =
  "@import '@nuxt/ui';\n@source not './node_modules/.nuxt-ui/ui/{card,page-hero,drawer}.ts';\n"

describe('the Nuxt UI themes the admin keeps from Tailwind', () => {
  it('are the names in the @source not of its stylesheet', () => {
    expect([excludedThemes(CSS), excludedThemes("@import '@nuxt/ui';\n")]).toEqual([
      ['card', 'page-hero', 'drawer'],
      [],
    ])
  })

  it('are named as the theme of each component, in kebab case', () => {
    expect([
      themeOf(`${UI}/components/DropdownMenu.vue?vue&type=script&setup=true&lang.js`),
      themeOf(`${UI}/vue/components/Link.vue`),
      themeOf('/w/packages/admin/app/components/DataTable.vue'),
    ]).toEqual(['dropdown-menu', 'link', undefined])
  })

  it('name each excluded theme of a bundled component once, in order', () => {
    const ids = [
      `${UI}/components/Drawer.vue`,
      `${UI}/components/Card.vue?vue&type=style`,
      `${UI}/components/Card.vue`,
      `${UI}/components/Button.vue`,
    ]
    expect(excludedInUse(ids, excludedThemes(CSS))).toEqual(['card', 'drawer'])
  })

  it('fail the build that bundles a component whose theme the stylesheet excludes', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'ui-sources-')), 'app.css')
    writeFileSync(file, CSS)
    const errors: string[] = []
    const context = {
      error(message: string): never {
        errors.push(message)
        throw new Error(message)
      },
    }
    const plugin = uiSources(file)
    plugin.generateBundle.call(context, undefined, {
      'Button.js': { type: 'chunk', moduleIds: [`${UI}/components/Button.vue`] },
      'index.css': { type: 'asset' },
    })
    expect(() =>
      plugin.generateBundle.call(context, undefined, {
        'Drawer.js': { type: 'chunk', moduleIds: [`${UI}/components/Drawer.vue`] },
      }),
    ).toThrow()
    expect(errors).toEqual([
      `${file} keeps Tailwind from the themes of drawer, which the admin bundles: remove them from its @source not`,
    ])
  })
})
