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
    expect(pipelineVersion).toBe('4')
  })
})

describe('the version of the pipeline', () => {
  const PINNED: Record<string, Record<string, string>> = {
    '0.9.2/4': {
      'bench/long-post.md': 'e9c620bee9742d7a',
      'blog/en/agents-write-with-contracts.md': '171b5a1641205dd7',
      'blog/en/edge-caching-basics.md': '799082d4478824a9',
      'blog/en/from-draft-to-published.md': 'cf6489ca20414fd3',
      'blog/en/markdown-as-source-of-truth.md': '6254da7eadaa9c57',
      'blog/en/one-deployment-many-sites.md': 'a023ea5245119e9e',
      'blog/es/agentes-que-escriben-con-contratos.md': '272a6393f2076caf',
      'blog/es/cache-en-el-borde.md': 'fb002607021bdf47',
      'blog/es/del-borrador-a-publicado.md': '55b2e3fe4f22ff09',
      'blog/es/markdown-como-fuente-de-verdad.md': '81ee58b0af2e8967',
      'blog/es/un-despliegue-muchos-sitios.md': 'da45139732c18391',
      'hostile/block-html.md': '542035f8d5eb708a',
      'hostile/bom.md': '84fc75dab1bf90f6',
      'hostile/broken-frontmatter.md': '7f3db387730837cb',
      'hostile/disallowed-attribute.md': 'e8d5ad21c6dd1b9d',
      'hostile/nested-emphasis.md': 'a73827e0ad7166c3',
      'hostile/raw-html.md': 'dc8b6d5caf07e5d6',
      'hostile/unknown-component.md': 'b55b858b7049fe3c',
      'hostile/unsafe-url.md': '59f22f012e262b25',
      'invalid/broken-internal-link.md': '4a847353dadeb727',
      'invalid/description-too-long.md': 'b70cc80bad4bade0',
      'invalid/image-without-alt.md': '030a16f819be1976',
      'invalid/missing-translation.md': '18f1f53ce2eace9a',
      'invalid/seo-title-too-long.md': '63d4712a48b95fb5',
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
