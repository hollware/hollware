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
    expect(comarkManifest.version).toBe('0.10.1')
    expect(COMARK_VERSION).toBe(comarkManifest.version)
  })

  it('is the version of @comark/html too, which pins comark to it, so a Worker holds one Comark', () => {
    expect(comarkHtmlManifest.version).toBe(COMARK_VERSION)
    expect(comarkHtmlManifest.dependencies.comark).toBe(COMARK_VERSION)
  })

  it('is stored with every result, next to the version of the pipeline', async () => {
    const { comarkVersion, pipelineVersion } = await accepted('Hello.')
    expect(comarkVersion).toBe('0.10.1')
    expect(pipelineVersion).toBe('4')
  })
})

describe('the version of the pipeline', () => {
  const PINNED: Record<string, Record<string, string>> = {
    '0.10.1/4': {
      'bench/long-post.md': 'bf3983799be7d8ef',
      'blog/en/agents-write-with-contracts.md': 'e827e2975fe3cdf2',
      'blog/en/edge-caching-basics.md': '0007011ebb4461b5',
      'blog/en/from-draft-to-published.md': '8d715e044d719b91',
      'blog/en/markdown-as-source-of-truth.md': '00464b1b38bdc012',
      'blog/en/one-deployment-many-sites.md': 'c4353fb0d10a86cc',
      'blog/es/agentes-que-escriben-con-contratos.md': '08daf9a3208ed955',
      'blog/es/cache-en-el-borde.md': 'e38e8b622c152181',
      'blog/es/del-borrador-a-publicado.md': 'd3f4f6c306b1abb5',
      'blog/es/markdown-como-fuente-de-verdad.md': '599f125734042e74',
      'blog/es/un-despliegue-muchos-sitios.md': '06fc75c8363fca8d',
      'hostile/block-html.md': 'dfb14adbf22fd211',
      'hostile/bom.md': '6661b8af07f0890c',
      'hostile/broken-frontmatter.md': '7f3db387730837cb',
      'hostile/disallowed-attribute.md': 'cec000ed338b087c',
      'hostile/nested-emphasis.md': 'a14db61bf53abb1a',
      'hostile/raw-html.md': '21777bf8ed7f1926',
      'hostile/unknown-component.md': '767ac146fa275362',
      'hostile/unsafe-url.md': '11bf1b5cd2ad052c',
      'invalid/broken-internal-link.md': 'be2ed92445e7f949',
      'invalid/description-too-long.md': 'c6c782ede1dc8f48',
      'invalid/image-without-alt.md': '0d1ed18ce9009bc0',
      'invalid/missing-translation.md': 'c8bf6818c7e8640c',
      'invalid/seo-title-too-long.md': '49a2c09346ebc096',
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
