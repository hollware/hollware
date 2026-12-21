export function parseJsonc(text: string): unknown {
  return JSON.parse(stripJsonc(text))
}

type Mode = 'code' | 'string' | 'line-comment' | 'block-comment'

function stripJsonc(text: string): string {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text
  let out = ''
  let mode: Mode = 'code'
  for (let i = 0; i < source.length; i += 1) {
    const char = source.charAt(i)
    const next = source.charAt(i + 1)
    if (mode === 'string') {
      out += char
      if (char === '\\') {
        out += next
        i += 1
      } else if (char === '"') {
        mode = 'code'
      }
    } else if (mode === 'line-comment') {
      if (char === '\n') {
        out += char
        mode = 'code'
      }
    } else if (mode === 'block-comment') {
      if (char === '*' && next === '/') {
        i += 1
        mode = 'code'
      } else if (char === '\n') {
        out += char
      }
    } else if (char === '"') {
      out += char
      mode = 'string'
    } else if (char === '/' && next === '/') {
      i += 1
      mode = 'line-comment'
    } else if (char === '/' && next === '*') {
      i += 1
      mode = 'block-comment'
    } else {
      out += char
    }
  }
  if (mode === 'block-comment') throw new SyntaxError('a /* comment is never closed')
  return dropTrailingCommas(out)
}

function dropTrailingCommas(code: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < code.length; i += 1) {
    const char = code.charAt(i)
    if (inString) {
      out += char
      if (char === '\\') {
        out += code.charAt(i + 1)
        i += 1
      } else if (char === '"') {
        inString = false
      }
    } else if (char === '"') {
      out += char
      inString = true
    } else if (char === ',' && /^\s*[}\]]/.test(code.slice(i + 1))) {
      continue
    } else {
      out += char
    }
  }
  return out
}

export type JsoncPath = readonly (string | number)[]

export interface JsoncComment {
  readonly path: JsoncPath | undefined
  readonly lines: readonly string[]
}

interface Token {
  readonly kind: 'punct' | 'string' | 'literal' | 'comment'
  readonly text: string
  readonly line: number
  readonly ownLine: boolean
}

function tokenize(text: string): Token[] {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text
  const tokens: Token[] = []
  let line = 1
  let lineHasCode = false
  let i = 0
  while (i < source.length) {
    const char = source.charAt(i)
    if (char === '\n') {
      line += 1
      lineHasCode = false
      i += 1
    } else if (/\s/.test(char)) {
      i += 1
    } else if (char === '/' && source.charAt(i + 1) === '/') {
      const end = source.indexOf('\n', i)
      const stop = end === -1 ? source.length : end
      tokens.push({ kind: 'comment', text: source.slice(i, stop), line, ownLine: !lineHasCode })
      i = stop
    } else if (char === '/' && source.charAt(i + 1) === '*') {
      const end = source.indexOf('*/', i + 2)
      if (end === -1) throw new SyntaxError('a /* comment is never closed')
      const body = source.slice(i, end + 2)
      tokens.push({ kind: 'comment', text: body, line, ownLine: !lineHasCode })
      line += body.split('\n').length - 1
      i = end + 2
    } else if (char === '"') {
      let j = i + 1
      while (j < source.length && source.charAt(j) !== '"') j += source.charAt(j) === '\\' ? 2 : 1
      if (j >= source.length) throw new SyntaxError('a string is never closed')
      tokens.push({ kind: 'string', text: source.slice(i, j + 1), line, ownLine: !lineHasCode })
      lineHasCode = true
      i = j + 1
    } else if ('{}[]:,'.includes(char)) {
      tokens.push({ kind: 'punct', text: char, line, ownLine: !lineHasCode })
      lineHasCode = true
      i += 1
    } else {
      const match = /^[-+\w.]+/.exec(source.slice(i))
      if (match === null) throw new SyntaxError(`unexpected character ${JSON.stringify(char)}`)
      tokens.push({ kind: 'literal', text: match[0], line, ownLine: !lineHasCode })
      lineHasCode = true
      i += match[0].length
    }
  }
  return tokens
}

function commentLines(text: string): string[] {
  if (text.startsWith('//')) return [text.trimEnd()]
  return text
    .slice(2, -2)
    .split('\n')
    .map((part) => part.trim().replace(/^\*(?!\/)\s?/, ''))
    .filter((part, index, parts) => part !== '' || (index > 0 && index < parts.length - 1))
    .map((part) => (part === '' ? '//' : `// ${part}`))
}

export function parseJsoncComments(text: string): {
  value: unknown
  comments: JsoncComment[]
} {
  const tokens = tokenize(text)
  const comments: JsoncComment[] = []
  let position = 0
  let pending: string[] = []

  const flush = (path: JsoncPath | undefined) => {
    if (pending.length > 0) comments.push({ path, lines: pending })
    pending = []
  }
  const collect = () => {
    while (tokens[position]?.kind === 'comment') {
      pending.push(...commentLines(tokens[position]?.text ?? ''))
      position += 1
    }
  }
  const next = (): Token => {
    collect()
    const token = tokens[position]
    if (token === undefined) throw new SyntaxError('the file ends too early')
    position += 1
    return token
  }
  const peek = (): Token | undefined => {
    collect()
    return tokens[position]
  }
  const trailing = (path: JsoncPath, line: number): boolean => {
    const after = tokens[position]
    const comma = after?.kind === 'punct' && after.text === ',' && after.line === line
    if (comma) position += 1
    const lines: string[] = []
    while (tokens[position]?.kind === 'comment' && tokens[position]?.line === line) {
      lines.push(...commentLines(tokens[position]?.text ?? ''))
      position += 1
    }
    if (lines.length > 0) comments.push({ path, lines })
    return comma
  }
  const lastLine = () => tokens[position - 1]?.line ?? 0

  const value = (path: JsoncPath): unknown => {
    const token = next()
    flush(path.length === 0 ? undefined : path)
    if (token.kind === 'string') return JSON.parse(token.text)
    if (token.kind === 'literal') return JSON.parse(token.text)
    if (token.text === '{') {
      const result: Record<string, unknown> = {}
      for (;;) {
        const head = peek()
        if (head?.text === '}') {
          flush(undefined)
          position += 1
          return result
        }
        const key = next()
        if (key.kind !== 'string') throw new SyntaxError(`expected a key, got ${key.text}`)
        const name: unknown = JSON.parse(key.text)
        if (typeof name !== 'string') throw new SyntaxError('expected a key')
        const at = [...path, name]
        flush(at)
        if (next().text !== ':') throw new SyntaxError(`expected : after ${key.text}`)
        result[name] = value(at)
        if (trailing(at, lastLine())) continue
        const after = peek()
        if (after?.text === ',') position += 1
        else if (after?.text !== '}') throw new SyntaxError('expected , or }')
      }
    }
    if (token.text === '[') {
      const result: unknown[] = []
      for (;;) {
        const head = peek()
        if (head?.text === ']') {
          flush(undefined)
          position += 1
          return result
        }
        const at = [...path, result.length]
        flush(at)
        result.push(value(at))
        if (trailing(at, lastLine())) continue
        const after = peek()
        if (after?.text === ',') position += 1
        else if (after?.text !== ']') throw new SyntaxError('expected , or ]')
      }
    }
    throw new SyntaxError(`unexpected ${token.text}`)
  }

  const root = value([])
  collect()
  flush(undefined)
  if (position < tokens.length) throw new SyntaxError('unexpected text after the end')
  return { value: root, comments }
}
