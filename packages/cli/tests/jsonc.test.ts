import { describe, expect, it } from 'vite-plus/test'

import { parseJsonc, parseJsoncComments } from '../src/jsonc.ts'

describe('parseJsonc', () => {
  it('reads the comments and the trailing commas of a wrangler.jsonc', () => {
    const text = `\uFEFF{
  // a line comment
  "name": "app", // after a value
  /* a block
     comment */
  "list": [1, 2, 3,],
  "nested": { "a": true, },
}
`
    expect(parseJsonc(text)).toEqual({ name: 'app', list: [1, 2, 3], nested: { a: true } })
  })

  it('leaves comment markers and commas inside strings alone', () => {
    const text = `{
  "url": "https://example.test//path",
  "block": "a /* not a comment */ b",
  "closing": "a, ]",
  "also": "x,}"
}`
    expect(parseJsonc(text)).toEqual({
      url: 'https://example.test//path',
      block: 'a /* not a comment */ b',
      closing: 'a, ]',
      also: 'x,}',
    })
  })

  it('keeps an escaped quote inside a string', () => {
    const text = String.raw`{ "quote": "say \"hi\" // still the string", "next": 1 // gone
}`
    expect(parseJsonc(text)).toEqual({ quote: 'say "hi" // still the string', next: 1 })
  })

  it('rejects a comment that never closes', () => {
    expect(() => parseJsonc('{ "a": 1 /* never closed }')).toThrow('a /* comment is never closed')
  })

  it.each(['{ "a": }', '{ "a": 1 "b": 2 }', ''])('rejects what is not JSON: %j', (text) => {
    expect(() => parseJsonc(text)).toThrow(SyntaxError)
  })
})

describe('parseJsoncComments', () => {
  it('gives each comment the property or item it sits above or beside', () => {
    const text = `\uFEFF// the file
{
  // above the name
  "name": "app", // beside the name
  "list": [
    /* above the
       first item */
    { "a": 1 },
    2, // beside the second
  ],
  "nested": {
    "deep": true,
    // before the end
  },
}
`
    expect(parseJsoncComments(text)).toEqual({
      value: { name: 'app', list: [{ a: 1 }, 2], nested: { deep: true } },
      comments: [
        { path: undefined, lines: ['// the file'] },
        { path: ['name'], lines: ['// above the name'] },
        { path: ['name'], lines: ['// beside the name'] },
        { path: ['list', 0], lines: ['// above the', '// first item'] },
        { path: ['list', 1], lines: ['// beside the second'] },
        { path: undefined, lines: ['// before the end'] },
      ],
    })
  })

  it('leaves comment markers inside strings alone', () => {
    expect(parseJsoncComments('{ "url": "https://x.test//a /* b */" }')).toEqual({
      value: { url: 'https://x.test//a /* b */' },
      comments: [],
    })
  })

  it('rejects what is not JSONC', () => {
    expect(() => parseJsoncComments('{ "a": 1 "b": 2 }')).toThrow(
      new SyntaxError('expected , or }'),
    )
    expect(() => parseJsoncComments('{ "a": 1 } x')).toThrow(
      new SyntaxError('unexpected text after the end'),
    )
    expect(() => parseJsoncComments('{ /* open')).toThrow(
      new SyntaxError('a /* comment is never closed'),
    )
  })
})
