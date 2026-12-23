import { describe, expect, it } from 'vite-plus/test'
import { checkComarkYaml } from '../guards/comark-yaml.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readRepoFiles } from '../support/repo.ts'

const isPackageSource = (path: string) => /^packages\/[^/]+\/src\/.+\.ts$/.test(path)

describe('comark yaml', () => {
  it('no package writes YAML through comark', () => {
    const sources = readRepoFiles(isPackageSource)
    expect(sources.some((source) => source.path === 'packages/core/src/markdown/format.ts')).toBe(
      true,
    )
    expect(describeViolations(checkComarkYaml(sources))).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const check = (text: string) => checkComarkYaml([file('packages/core/src/a.ts', text)])

    it("accepts comark's body renderer, its frontmatter reader, the words in a comment and longer strings", () => {
      expect(
        check(
          [
            "const render = await import('comark/render')",
            "await render.render(document, { format: 'markdown/comark' })",
            "import { parseFrontmatter } from 'comark'",
            '// renderFrontmatter(data)',
            "log('renderMarkdown is not used')",
            'render[`renderMarkdown${suffix}`](document)',
            "render['render'](document)",
          ].join('\n'),
        ),
      ).toEqual([])
    })

    it('reports renderMarkdown called on a namespace, with the YAML options it is handed', () => {
      expect(
        check(
          'const a = 1\nawait render.renderMarkdown(document, { frontmatterOptions: { schema } })',
        ),
      ).toEqual([
        {
          rule: 'comark-yaml/writer',
          file: 'packages/core/src/a.ts',
          message:
            "line 2 uses renderMarkdown, which writes YAML with the js-yaml comark resolves, another copy in a pnpm install: write it with the package's own js-yaml",
        },
        {
          rule: 'comark-yaml/writer',
          file: 'packages/core/src/a.ts',
          message:
            "line 2 uses frontmatterOptions, which writes YAML with the js-yaml comark resolves, another copy in a pnpm install: write it with the package's own js-yaml",
        },
      ])
    })

    it.each([
      ["render.render(document, { 'frontmatterOptions': { schema } })", 1, 'frontmatterOptions'],
      ["render.render(document, { ['frontmatterOptions']: { schema } })", 1, 'frontmatterOptions'],
      ['render.render(document, { [`frontmatterOptions`]: { schema } })', 1, 'frontmatterOptions'],
      ["const { 'renderMarkdown': write } = render", 1, 'renderMarkdown'],
      ["await render['renderMarkdown'](document)", 1, 'renderMarkdown'],
      ['await render[`renderFrontmatter`](data, text)', 1, 'renderFrontmatter'],
      ["class Writer { 'renderMarkdown'() {} }", 1, 'renderMarkdown'],
      ["class Writer { ['frontmatterOptions'] = {} }", 1, 'frontmatterOptions'],
      [
        "import { renderMarkdown as write } from 'comark/render'\nawait write(document)",
        1,
        'renderMarkdown',
      ],
      ["import { 'renderMarkdown' as write } from 'comark/render'", 1, 'renderMarkdown'],
      ["export { 'renderFrontmatter' as write } from 'comark/render'", 1, 'renderFrontmatter'],
      ["const write = 1\nexport { write as 'renderMarkdown' }", 2, 'renderMarkdown'],
      ["Reflect.get(render, 'renderMarkdown')", 1, 'renderMarkdown'],
      ["const key = 'renderMarkdown'\nrender[key](document)", 1, 'renderMarkdown'],
      ["interface Options { 'frontmatterOptions': object }", 1, 'frontmatterOptions'],
      ["type Key = 'renderFrontmatter'", 1, 'renderFrontmatter'],
      ["log('frontmatterOptions')", 1, 'frontmatterOptions'],
      ['const name = `renderFrontmatter`', 1, 'renderFrontmatter'],
      ['const options = { frontmatterOptions }', 1, 'frontmatterOptions'],
    ])('reports %s', (text, line, name) => {
      expect(check(text).map((v) => v.message)).toEqual([
        `line ${line} uses ${name}, which writes YAML with the js-yaml comark resolves, another copy in a pnpm install: write it with the package's own js-yaml`,
      ])
    })

    it('reports renderFrontmatter imported by name', () => {
      expect(
        check("import { renderFrontmatter } from 'comark/render'").map((v) => v.message),
      ).toEqual([
        "line 1 uses renderFrontmatter, which writes YAML with the js-yaml comark resolves, another copy in a pnpm install: write it with the package's own js-yaml",
      ])
    })
  })
})
