import { describe, expect, it } from 'vite-plus/test'
import { unstable_getDevCompatibilityDate } from 'wrangler'
import { checkWranglerDates } from '../guards/wrangler-dates.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { repoFiles } from '../support/repo.ts'
import { readWorkerConfigs } from '../support/worker-configs.ts'

describe('wrangler compatibility dates', () => {
  it('no Worker config is newer than the workerd that wrangler bundles', async () => {
    const configs = await readWorkerConfigs()
    expect(configs.map((config) => config.path)).toEqual([
      'apps/playground/cloudflare.config.ts',
      'apps/web/wrangler.jsonc',
      'examples/agents-worker/cloudflare.config.ts',
      'examples/astro-blog/cloudflare.config.ts',
      'examples/nuxt-blog/wrangler.jsonc',
      'examples/react-router-blog/cloudflare.config.ts',
      'examples/worker-site/cloudflare.config.ts',
      'packages/server/cloudflare.config.ts',
      'templates/starter/cloudflare.config.ts',
      'tests/conformance/worker/cloudflare.config.ts',
    ])
    const violations = checkWranglerDates({
      configs,
      otherFormats: repoFiles().filter((path) => /(^|\/)wrangler\.(toml|json)$/.test(path)),
      latestSupported: unstable_getDevCompatibilityDate(),
    })
    expect(describeViolations(violations)).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const check = (text: string, latestSupported = '2026-10-06', otherFormats: string[] = []) =>
      checkWranglerDates({
        configs: [file('apps/x/wrangler.jsonc', text)],
        otherFormats,
        latestSupported,
      })

    it('accepts a date equal to or older than the latest supported, in real JSONC', () => {
      const jsonc = `{
        // comments, "quotes" and URLs with // inside are fine
        "$schema": "https://example.com/schema.json",
        /* block */ "compatibility_date": "2026-10-06", // trailing comment
        "d1_databases": [{ "binding": "DB", },],
      }`
      expect(check(jsonc)).toEqual([])
      expect(check('{ "compatibility_date": "2025-01-01" }')).toEqual([])
    })

    it('reports a date newer than the latest supported', () => {
      expect(check('{ "compatibility_date": "2099-01-01" }')).toEqual([
        {
          rule: 'wrangler-dates/too-new',
          file: 'apps/x/wrangler.jsonc',
          message:
            '"compatibility_date" 2099-01-01 is newer than 2026-10-06, the latest date the installed workerd supports: use 2026-10-06 or older',
        },
      ])
      expect(check('{ "compatibility_date": "2026-10-07" }')).toHaveLength(1)
    })

    it('reports a missing or malformed date', () => {
      for (const text of [
        '{ "name": "x" }',
        '{ "compatibility_date": "yesterday" }',
        '{ "compatibility_date": 20261006 }',
      ]) {
        const result = check(text)
        expect(result.map((violation) => violation.rule)).toEqual(['wrangler-dates/missing'])
      }
      expect(check('{ "name": "x" }')[0]?.message).toBe(
        '"compatibility_date" must be a YYYY-MM-DD date, found undefined',
      )
    })

    it('reports a file that is not JSONC', () => {
      expect(check('{ "compatibility_date": ')).toEqual([
        {
          rule: 'wrangler-dates/invalid',
          file: 'apps/x/wrangler.jsonc',
          message: 'the file is not valid JSONC holding an object',
        },
      ])
    })

    it('reports a Worker config in another format, which the guard cannot read', () => {
      expect(
        check('{ "compatibility_date": "2026-10-06" }', '2026-10-06', ['apps/y/wrangler.toml']),
      ).toEqual([
        {
          rule: 'wrangler-dates/format',
          file: 'apps/y/wrangler.toml',
          message:
            'Worker configs are cloudflare.config.ts, or wrangler.jsonc where Nitro builds the Worker: the compatibility date of any other format is not checked',
        },
      ])
    })
  })
})
