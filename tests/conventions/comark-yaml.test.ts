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

    it("accepts comark's body renderer, its frontmatter reader and the words in a string or a comment", () => {
      expect(
        check(
          [
            "const render = await import('comark/render')",
            "await render.render(document, { format: 'markdown/comark' })",
            "import { parseFrontmatter } from 'comark'",
            "const text = 'renderMarkdown'",
            '// renderFrontmatter(data)',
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

    it('reports renderFrontmatter imported by name', () => {
      expect(
        check("import { renderFrontmatter } from 'comark/render'").map((v) => v.message),
      ).toEqual([
        "line 1 uses renderFrontmatter, which writes YAML with the js-yaml comark resolves, another copy in a pnpm install: write it with the package's own js-yaml",
      ])
    })
  })
})
