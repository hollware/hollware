import { describe, expect, it } from 'vite-plus/test'

import { ERROR_CODES } from '../../packages/core/src/errors.ts'
import { ERROR_STATUSES } from '../../packages/server/src/http/error-statuses.ts'
import { checkErrorStatuses } from '../guards/error-statuses.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readRepoFiles } from '../support/repo.ts'

const TABLE_PATH = 'packages/server/src/http/error-statuses.ts'

const isServerSource = (path: string) => /^packages\/server\/src\/.+\.ts$/.test(path)

describe('error statuses', () => {
  it('give every error code but internal a status other than 500, from one table', () => {
    const sources = readRepoFiles(isServerSource)
    expect(sources.length).toBeGreaterThan(40)
    const violations = checkErrorStatuses({
      codes: ERROR_CODES,
      table: { path: TABLE_PATH, name: 'ERROR_STATUSES', statuses: ERROR_STATUSES },
      sources,
    })
    expect(describeViolations(violations)).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const check = (statuses: Record<string, number>, ...texts: string[]) =>
      describeViolations(
        checkErrorStatuses({
          codes: ['invalid_input', 'conflict', 'timeout', 'unavailable', 'internal'],
          table: { path: 'table.ts', name: 'STATUSES', statuses },
          sources: texts.map((text, index) => file(`route-${index}.ts`, text)),
        }),
      )
    const complete = {
      invalid_input: 400,
      conflict: 409,
      timeout: 504,
      unavailable: 503,
      internal: 500,
    }

    it('accepts a complete table, and lookups through it', () => {
      expect(
        check(
          complete,
          'json(body, STATUSES[error.code])',
          'FIX[spec.effect]; codes[error]; FIX[names[code]]',
        ),
      ).toEqual([])
    })

    it('reports a code with no status, with 500 or with no error status, and internal not 500', () => {
      expect(
        check({ invalid_input: 200, conflict: 500, unavailable: 600, internal: 503, retired: 410 }),
      ).toEqual([
        'table.ts: [error-statuses/status] STATUSES answers invalid_input with 200: an error of the caller or of a dependency takes a 4xx or a 5xx other than 500.',
        'table.ts: [error-statuses/status] STATUSES answers conflict with 500: an error of the caller or of a dependency takes a 4xx or a 5xx other than 500.',
        'table.ts: [error-statuses/missing] STATUSES gives the code timeout no status: give it one.',
        'table.ts: [error-statuses/status] STATUSES answers unavailable with 600: an error of the caller or of a dependency takes a 4xx or a 5xx other than 500.',
        'table.ts: [error-statuses/internal] STATUSES answers internal with 503, not 500.',
        'table.ts: [error-statuses/unknown] STATUSES holds retired, which is no error code: remove it.',
      ])
    })

    it('reports a lookup of an error code in a table of its own', () => {
      expect(check(complete, 'const a = 1\nreturn json(body, STATUS[error.code] ?? 500)')).toEqual([
        'route-0.ts: [error-statuses/own-table] line 2 looks up an error code outside STATUSES: answer it with STATUSES of table.ts.',
      ])
    })
  })
})
