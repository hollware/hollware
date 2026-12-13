import comarkHtmlManifest from '../../node_modules/@comark/html/package.json' with { type: 'json' }
import comarkManifest from '../../node_modules/comark/package.json' with { type: 'json' }
import { describe, expect, it } from 'vite-plus/test'

import { CONTENT_FIXTURES } from '../../../../tests/fixtures/content.ts'
import { processMarkdown } from '../../src/markdown/process.ts'
import { COMARK_VERSION, PIPELINE_VERSION } from '../../src/markdown/versions.ts'
import { accepted, BLOG_OPTIONS, warmUpComark } from './support.ts'

warmUpComark()

describe('the version of Comark', () => {
  it('is the version of the comark that is installed', () => {
    expect(comarkManifest.version).toBe('0.9.2')
    expect(COMARK_VERSION).toBe(comarkManifest.version)
  })

  it('is the version of @comark/html too, which pins comark to it, so a Worker holds one Comark', () => {
    expect(comarkHtmlManifest.version).toBe(COMARK_VERSION)
    expect(comarkHtmlManifest.dependencies.comark).toBe(COMARK_VERSION)
  })

  it('is stored with every result, next to the version of the pipeline', async () => {
    const { comarkVersion, pipelineVersion } = await accepted('Hello.')
    expect(comarkVersion).toBe('0.9.2')
    expect(pipelineVersion).toBe('3')
  })
})

describe('the version of the pipeline', () => {
  const PINNED: Record<string, Record<string, string>> = {
    '0.9.2/3': {
      'bench/long-post.md': '6696dce8e533a58b',
      'blog/en/agents-write-with-contracts.md': '34bd87564ae30c0c',
      'blog/en/edge-caching-basics.md': 'e5246c2d98137454',
      'blog/en/from-draft-to-published.md': '540a59c99c32c676',
      'blog/en/markdown-as-source-of-truth.md': 'feb6f0f38948b571',
      'blog/en/one-deployment-many-sites.md': 'c983cf0b9aa218b6',
      'blog/es/agentes-que-escriben-con-contratos.md': '601176a181f51c77',
      'blog/es/cache-en-el-borde.md': '72c1179520efdbad',
      'blog/es/del-borrador-a-publicado.md': 'a6cf545474fb3389',
      'blog/es/markdown-como-fuente-de-verdad.md': 'd407665c7afdf37a',
      'blog/es/un-despliegue-muchos-sitios.md': '71b8364cf3842a09',
      'hostile/block-html.md': 'e5d059913e12b76d',
      'hostile/bom.md': '1bffbba7570dc3ec',
      'hostile/broken-frontmatter.md': '7f3db387730837cb',
      'hostile/disallowed-attribute.md': 'e66e5742dec26f9d',
      'hostile/nested-emphasis.md': 'f40d045463010fbb',
      'hostile/raw-html.md': '34e24762215964fd',
      'hostile/unknown-component.md': '4663b7660043e320',
      'hostile/unsafe-url.md': 'fd225a96db14f4e4',
      'invalid/broken-internal-link.md': 'be549b366d75ec70',
      'invalid/description-too-long.md': '71a0e1c7890085f4',
      'invalid/image-without-alt.md': '58c6251d4b149f92',
      'invalid/missing-translation.md': '2758f599ddfa3410',
      'invalid/seo-title-too-long.md': '979fe6faefefc5bb',
    },
  }

  async function digest(text: string): Promise<string> {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 16)
  }

  async function fingerprints(): Promise<Record<string, string>> {
    const found: Record<string, string> = {}
    for (const fixture of CONTENT_FIXTURES) {
      const result = await processMarkdown(fixture.markdown, BLOG_OPTIONS)
      found[fixture.path] = await digest(JSON.stringify(result))
    }
    return found
  }

  it('is pinned to the output it makes for every shared fixture', async () => {
    expect(await fingerprints()).toStrictEqual(PINNED[`${COMARK_VERSION}/${PIPELINE_VERSION}`])
  })
})
