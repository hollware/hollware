import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'
import * as shims from '../src/unicode-shims.ts'

const bundled = async (through: readonly string[]): Promise<Record<string, RegExp>> => {
  const path = [...through, 'uc.micro'].reduce(
    (from, specifier) => createRequire(from).resolve(specifier),
    fileURLToPath(import.meta.resolve('../../core/package.json')),
  )
  const module: Record<string, RegExp> = await import(pathToFileURL(path).href)
  return Object.fromEntries(
    Object.entries(module).filter(([name]) => name !== 'default' && name !== 'module.exports'),
  )
}

describe('the Unicode categories Markdown gets from @hollware/server/unicode-shims', () => {
  it('are the regular expressions the parser and its links would read, and no other', async () => {
    for (const through of [
      ['comark/core', 'markdown-exit/core'],
      ['comark/plugins/linkify', 'linkify-it'],
    ]) {
      expect({ ...shims }).toStrictEqual(await bundled(through))
    }
    expect(Object.keys(shims).sort()).toStrictEqual(['Any', 'Cc', 'Cf', 'P', 'S', 'Z'])
  })

  it('tell punctuation from symbols, in and out of the basic plane', () => {
    expect(['¿', '、', '\u{1056F}', '€', 'a'].map((char) => shims.P.test(char))).toEqual([
      true,
      true,
      true,
      false,
      false,
    ])
    expect(['€', '😀', '¿', 'a'].map((char) => shims.S.test(char))).toEqual([
      true,
      true,
      false,
      false,
    ])
  })
})
