import { HollwareClientError } from '@hollware/client'
import { createError, setResponseHeader, type H3Event } from 'h3'

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined
}

export async function answer<Value extends { outcome: string }>(
  event: H3Event,
  read: () => Promise<Value>,
): Promise<Exclude<Value, { outcome: 'not_found' }>> {
  let value: Value
  try {
    value = await read()
  } catch (error) {
    const code = codeOf(error)
    if (code === 'unknown_section' || code === 'unknown_content_version') {
      throw createError({
        statusCode: 404,
        statusMessage: `No such ${code === 'unknown_section' ? 'section' : 'version'} in Hollware`,
      })
    }
    if (error instanceof HollwareClientError) {
      throw createError({ statusCode: error.status, statusMessage: error.message })
    }
    throw error
  }
  if (value.outcome === 'not_found') {
    const { outcome: _outcome, ...found } = value
    throw createError({
      statusCode: 404,
      statusMessage: 'Not found in Hollware',
      ...(Object.keys(found).length === 0 ? {} : { data: found }),
    })
  }
  setResponseHeader(event, 'cache-control', 'no-cache')
  return value as Exclude<Value, { outcome: 'not_found' }>
}

export { forPage, forPageAnswer } from '../page-fields.ts'
