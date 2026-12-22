import { readFileSync } from 'node:fs'

import { Validator } from '@cfworker/json-schema'
import type { JsonSchemaType, jsonSchemaValidator } from '@modelcontextprotocol/server'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/server/validators/cf-worker'
import { parseSync } from 'vite-plus'
import { describe, expect, it, vi } from 'vite-plus/test'
import { DefaultJsonSchemaValidator, process } from '../src/mcp-shims.ts'

type Options = ConstructorParameters<typeof CfWorkerJsonSchemaValidator>[0]

const answers = (options: Options, schema: JsonSchemaType, input: unknown) => {
  const run = (validator: jsonSchemaValidator) => {
    try {
      return validator.getValidator(schema)(input)
    } catch (error) {
      return { threw: error instanceof Error ? error.message : String(error) }
    }
  }
  return {
    ours: run(new DefaultJsonSchemaValidator(options)),
    sdk: run(new CfWorkerJsonSchemaValidator(options)),
  }
}

const OBJECT = {
  type: 'object',
  properties: { acknowledge: { type: 'boolean' }, count: { type: 'integer', minimum: 1 } },
  required: ['acknowledge'],
}

describe('the validator the MCP SDK gets from @hollware/server/mcp-shims', () => {
  it('accepts what the schema allows, with the input as its data', () => {
    const input = { acknowledge: true, count: 2 }
    const { ours, sdk } = answers(undefined, OBJECT, input)
    expect(ours).toEqual({ valid: true, data: input, errorMessage: undefined })
    expect(ours).toEqual(sdk)
  })

  it('stops at the first error unless told to report them all', () => {
    const input = { acknowledge: 'yes', count: 0 }
    const first = answers(undefined, OBJECT, input)
    expect(first.ours).toEqual({
      valid: false,
      data: undefined,
      errorMessage:
        '#: Property "acknowledge" does not match schema.; #/acknowledge: Instance type "string" is invalid. Expected "boolean".',
    })
    expect(first.ours).toEqual(first.sdk)
    const all = answers({ shortcircuit: false }, OBJECT, input)
    expect(all.ours).toEqual({
      valid: false,
      data: undefined,
      errorMessage:
        '#: Property "acknowledge" does not match schema.; #/acknowledge: Instance type "string" is invalid. Expected "boolean".; #: Property "count" does not match schema.; #/count: 0 is less than 1.',
    })
    expect(all.ours).toEqual(all.sdk)
  })

  it('validates by the dialect a schema declares, with or without its trailing #', () => {
    const sibling = {
      definitions: { s: { type: 'string' } },
      $ref: '#/definitions/s',
      minLength: 3,
    }
    const tooShort = {
      valid: false,
      data: undefined,
      errorMessage: '#: String is too short (1 < 3).',
    }
    const ignored = { valid: true, data: 'a', errorMessage: undefined }
    for (const [dialect, expected] of [
      [undefined, tooShort],
      ['https://json-schema.org/draft/2020-12/schema#', tooShort],
      ['http://json-schema.org/draft/2020-12/schema', tooShort],
      ['https://json-schema.org/draft/2019-09/schema', tooShort],
      ['http://json-schema.org/draft/2019-09/schema#', tooShort],
      ['https://json-schema.org/draft-07/schema', ignored],
      ['http://json-schema.org/draft-07/schema#', ignored],
      ['https://json-schema.org/draft-06/schema', ignored],
      ['http://json-schema.org/draft-06/schema#', ignored],
    ] as const) {
      const schema = dialect === undefined ? sibling : { $schema: dialect, ...sibling }
      const { ours, sdk } = answers(undefined, schema, 'a')
      expect(ours).toEqual(expected)
      expect(ours).toEqual(sdk)
    }
  })

  it.each([
    ['https://json-schema.org/draft/2019-09/schema', '2019-09'],
    ['http://json-schema.org/draft/2019-09/schema#', '2019-09'],
    ['https://json-schema.org/draft/2020-12/schema#', '2020-12'],
  ])('passes %s to the shared validator', ($schema, draft) => {
    using validate = vi.spyOn(Validator.prototype, 'validate')
    new DefaultJsonSchemaValidator().getValidator({ $schema, type: 'string' })('ok')
    expect(validate.mock.contexts).toMatchObject([{ draft }])
  })

  it('refuses a dialect it does not know, unless a draft is given', () => {
    const schema = {
      $schema: 'http://json-schema.org/draft-04/schema#',
      definitions: { s: { type: 'string' } },
      $ref: '#/definitions/s',
      minLength: 3,
    }
    const refused = answers(undefined, schema, 'a')
    expect(refused.ours).toEqual({
      threw:
        'JSON Schema declares an unsupported dialect ("$schema": "http://json-schema.org/draft-04/schema#"). The default validator supports JSON Schema 2020-12, 2019-09, draft-07, and draft-06; pass an explicit { draft } to CfWorkerJsonSchemaValidator to validate other dialects.',
    })
    expect(refused.ours).toEqual(refused.sdk)
    const long = `https://example.com/${'d'.repeat(179)}XYZ`
    const cut = answers(undefined, { ...schema, $schema: long }, 'a')
    expect(cut.ours).toEqual({
      threw: `JSON Schema declares an unsupported dialect ("$schema": "https://example.com/${'d'.repeat(179)}X"). The default validator supports JSON Schema 2020-12, 2019-09, draft-07, and draft-06; pass an explicit { draft } to CfWorkerJsonSchemaValidator to validate other dialects.`,
    })
    expect(cut.ours).toEqual(cut.sdk)
    for (const [draft, expected] of [
      ['4', { valid: true, data: 'a', errorMessage: undefined }],
      [
        '2020-12',
        { valid: false, data: undefined, errorMessage: '#: String is too short (1 < 3).' },
      ],
    ] as const) {
      const forced = answers({ draft }, schema, 'a')
      expect(forced.ours).toEqual(expected)
      expect(forced.ours).toEqual(forced.sdk)
    }
  })

  it('is a validator of its own, not the one of the SDK that inlines a second JSON Schema', () => {
    expect(DefaultJsonSchemaValidator).not.toBe(CfWorkerJsonSchemaValidator)
    expect(Object.getPrototypeOf(DefaultJsonSchemaValidator)).toBe(Function.prototype)
  })

  it('takes from the MCP SDK no value but its preloaded schemas, so the SDK validator stays out of the Worker', () => {
    const path = `${import.meta.dirname}/../src/mcp-shims.ts`
    const { program } = parseSync(path, readFileSync(path, 'utf8'))
    const values = program.body.flatMap((statement) =>
      statement.type !== 'ImportDeclaration' || statement.importKind === 'type'
        ? []
        : statement.specifiers.flatMap((specifier) =>
            specifier.type === 'ImportSpecifier' && specifier.importKind === 'type'
              ? []
              : [`${statement.source.value} ${specifier.local.name}`],
          ),
    )

    expect(values).toEqual([
      '@cfworker/json-schema Validator',
      '@modelcontextprotocol/server preloadSchemas',
    ])
  })

  it('has no standard input or output to give', () => {
    expect(() => process.stdin).toThrow(
      'StdioServerTransport is not supported in this environment. Use StreamableHTTPServerTransport instead.',
    )
    expect(() => process.stdout).toThrow(
      'StdioServerTransport is not supported in this environment.',
    )
  })
})
