import { Validator, type Schema, type SchemaDraft } from '@cfworker/json-schema'
import {
  preloadSchemas,
  type JsonSchemaType,
  type JsonSchemaValidator,
  type jsonSchemaValidator,
} from '@modelcontextprotocol/server'

preloadSchemas()

const DIALECTS: ReadonlyMap<string, SchemaDraft> = new Map([
  ['https://json-schema.org/draft/2020-12/schema', '2020-12'],
  ['http://json-schema.org/draft/2020-12/schema', '2020-12'],
  ['https://json-schema.org/draft/2019-09/schema', '2019-09'],
  ['http://json-schema.org/draft/2019-09/schema', '2019-09'],
  ['https://json-schema.org/draft-07/schema', '7'],
  ['http://json-schema.org/draft-07/schema', '7'],
  ['https://json-schema.org/draft-06/schema', '7'],
  ['http://json-schema.org/draft-06/schema', '7'],
])

function draftOf(schema: JsonSchemaType): SchemaDraft {
  const declared: unknown = '$schema' in schema ? schema.$schema : undefined
  if (typeof declared !== 'string') return '2020-12'
  const draft = DIALECTS.get(declared.replace(/#$/, ''))
  if (draft !== undefined) return draft
  throw new Error(
    `JSON Schema declares an unsupported dialect ("$schema": "${declared.slice(0, 200)}"). The default validator supports JSON Schema 2020-12, 2019-09, draft-07, and draft-06; pass an explicit { draft } to CfWorkerJsonSchemaValidator to validate other dialects.`,
  )
}

export class DefaultJsonSchemaValidator implements jsonSchemaValidator {
  readonly #shortcircuit: boolean
  readonly #draft: SchemaDraft | undefined

  constructor(options?: { shortcircuit?: boolean; draft?: SchemaDraft }) {
    this.#shortcircuit = options?.shortcircuit ?? true
    this.#draft = options?.draft
  }

  getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
    const validator = new Validator(
      schema as Schema,
      this.#draft ?? draftOf(schema),
      this.#shortcircuit,
    )
    return (input) => {
      const result = validator.validate(input)
      return result.valid
        ? { valid: true, data: input as T, errorMessage: undefined }
        : {
            valid: false,
            data: undefined,
            errorMessage: result.errors
              .map((error) => `${error.instanceLocation}: ${error.error}`)
              .join('; '),
          }
    }
  }
}

function notSupported(): never {
  throw new Error(
    'StdioServerTransport is not supported in this environment. Use StreamableHTTPServerTransport instead.',
  )
}

export const process = {
  get stdin(): never {
    return notSupported()
  },
  get stdout(): never {
    return notSupported()
  },
}
