import { HollwareError } from '@hollware/core'

import type { View } from '../ports.ts'

export interface CursorPosition {
  readonly key: string | number
  readonly id: string
}

function invalidCursor(): HollwareError {
  return new HollwareError(
    'invalid_input',
    'The cursor is not valid for this listing.',
    'Pass the nextCursor of the previous answer unchanged, to the same operation, or leave cursor out to start from the first page.',
  )
}

function encodeBase64Url(text: string): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function decodeBase64Url(text: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function tagOf(view: View, order: string, collection: string): string {
  const scope = `${order}${collection === '' ? '' : `@${collection}`}`
  if (typeof view === 'string') return `${view}${scope}`
  return 'entry' in view ? `draft:${view.entry}${scope}` : `candidate:${view.changeset}${scope}`
}

export function encodeCursor(
  view: View,
  position: CursorPosition,
  order = '',
  collection = '',
): string {
  return encodeBase64Url(
    JSON.stringify({ v: tagOf(view, order, collection), k: position.key, i: position.id }),
  )
}

export function decodeCursor(
  cursor: string,
  view: View,
  order = '',
  collection = '',
): CursorPosition {
  const text = decodeBase64Url(cursor)
  const value = text === null ? undefined : parseJson(text)
  if (
    typeof value === 'object' &&
    value !== null &&
    'v' in value &&
    'k' in value &&
    'i' in value &&
    value.v === tagOf(view, order, collection) &&
    (typeof value.k === 'string' || (order !== '' && typeof value.k === 'number')) &&
    typeof value.i === 'string'
  ) {
    return { key: value.k, id: value.i }
  }
  throw invalidCursor()
}
