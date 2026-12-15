import { describe, expect, it } from 'vite-plus/test'

import { OPERATIONS } from '../../packages/core/src/operations/index.ts'
import { BOUNDARY, checkDispatch, INVOKE } from '../guards/dispatch.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readRepoFiles } from '../support/repo.ts'

const isServerSource = (path: string) => /^packages\/server\/src\/.+\.ts$/.test(path)

const WRITES: ReadonlySet<string> = new Set(
  OPERATIONS.filter((operation) => operation.effect !== 'read').map((operation) => operation.name),
)

describe('dispatch', () => {
  it('packages/server/src calls a handler that changes a site only through the boundary', () => {
    const sources = readRepoFiles(isServerSource)
    expect(sources.map((source) => source.path)).toEqual(
      expect.arrayContaining([BOUNDARY, INVOKE, 'packages/server/src/schedule/run.ts']),
    )
    expect(WRITES.has('publish')).toBe(true)
    expect(WRITES.has('get_entry')).toBe(false)
    expect(describeViolations(checkDispatch(sources, WRITES))).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const writes = new Set(['publish', 'unpublish'])
    const check = (path: string, text: string) => checkDispatch([file(path, text)], writes)

    it('accepts a read handler, the table passed whole, and the boundary importing invoke', () => {
      expect(
        check(
          'packages/server/src/rpc/methods.ts',
          [
            'run(deps.handlers.get_entry)',
            'createCron({ handlers })',
            'const all = await handlers.all()',
          ].join('\n'),
        ),
      ).toEqual([])
      expect(check(BOUNDARY, "import { invoke } from './ops/invoke.ts'")).toEqual([])
      expect(check(INVOKE, 'const handler = handlers[spec.name]')).toEqual([])
    })

    it('reports the handler of a write read from the table', () => {
      expect(
        check('packages/server/src/schedule/run.ts', 'const a = 1\nawait handlers.publish(input)'),
      ).toEqual([
        {
          rule: 'dispatch/handler',
          file: 'packages/server/src/schedule/run.ts',
          message: `line 2 reads the handler of publish, which changes a site: call it through ${BOUNDARY}`,
        },
      ])
      expect(
        check('packages/server/src/cron.ts', 'deps.handlers.unpublish(input)').map(
          (violation) => violation.rule,
        ),
      ).toEqual(['dispatch/handler'])
    })

    it('reports a handler picked by a computed name or taken out of the table', () => {
      expect(check('packages/server/src/http/ops-api.ts', 'options.handlers[name](input)')).toEqual(
        [
          {
            rule: 'dispatch/handler',
            file: 'packages/server/src/http/ops-api.ts',
            message: `line 1 picks a handler by a computed name: only ${INVOKE} does, behind ${BOUNDARY}`,
          },
        ],
      )
      expect(
        check('packages/server/src/cron.ts', 'const { publish, get_entry } = handlers').map(
          (violation) => violation.message,
        ),
      ).toEqual([
        `line 1 takes the handler of publish out of the table: call it through ${BOUNDARY}`,
      ])
    })

    it('reports invoke imported by any module but the boundary', () => {
      expect(
        check('packages/server/src/mcp/endpoint.ts', "import { invoke } from '../ops/invoke.ts'"),
      ).toEqual([
        {
          rule: 'dispatch/invoke',
          file: 'packages/server/src/mcp/endpoint.ts',
          message: `line 1 imports ${INVOKE}: only ${BOUNDARY} invokes an operation, after it authorizes and parses it`,
        },
      ])
      expect(
        check(
          'packages/server/src/cron.ts',
          "const { invoke } = await import('./ops/invoke.ts')",
        ).map((violation) => violation.rule),
      ).toEqual(['dispatch/invoke'])
    })
  })
})
