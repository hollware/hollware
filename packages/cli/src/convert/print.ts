export type Node =
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'object'; readonly entries: readonly Entry[]; readonly expand?: boolean }
  | { readonly kind: 'array'; readonly items: readonly Item[] }
  | { readonly kind: 'call'; readonly callee: string; readonly args: readonly Node[] }

export interface Entry {
  readonly key: string
  readonly value: Node
  readonly comments: readonly string[]
}

export interface Item {
  readonly value: Node
  readonly comments: readonly string[]
}

const WIDTH = 100

export function code(text: string): Node {
  return { kind: 'code', text }
}

export function quote(value: string): string {
  const escaped = JSON.stringify(value)
    .slice(1, -1)
    .replaceAll(String.raw`\"`, '"')
  const singles = value.split("'").length - 1
  const doubles = value.split('"').length - 1
  return singles > doubles
    ? `"${escaped.replaceAll('"', String.raw`\"`)}"`
    : `'${escaped.replaceAll("'", String.raw`\'`)}'`
}

export function literal(value: unknown): Node {
  if (typeof value === 'string') return code(quote(value))
  if (Array.isArray(value)) {
    const values: readonly unknown[] = value
    return { kind: 'array', items: values.map((item) => ({ value: literal(item), comments: [] })) }
  }
  if (typeof value === 'object' && value !== null) {
    return {
      kind: 'object',
      entries: Object.entries(value).map(([key, item]) => ({
        key,
        value: literal(item),
        comments: [],
      })),
    }
  }
  return code(JSON.stringify(value))
}

function keyOf(key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? key : quote(key)
}

function isWideObject(node: Node): boolean {
  return (
    (node.kind === 'object' && node.entries.length > 1) ||
    (node.kind === 'array' && node.items.length > 1)
  )
}

function flat(node: Node): string | undefined {
  switch (node.kind) {
    case 'code':
      return node.text
    case 'object': {
      if (node.entries.length === 0) return '{}'
      if (node.expand === true || node.entries.some((entry) => entry.comments.length > 0)) {
        return undefined
      }
      const parts: string[] = []
      for (const entry of node.entries) {
        const value = flat(entry.value)
        if (value === undefined) return undefined
        parts.push(
          entry.value.kind === 'code' && value === entry.key
            ? value
            : `${keyOf(entry.key)}: ${value}`,
        )
      }
      return `{ ${parts.join(', ')} }`
    }
    case 'array': {
      if (node.items.length === 0) return '[]'
      if (node.items.some((item) => item.comments.length > 0)) return undefined
      if (node.items.length > 1 && node.items.every((item) => isWideObject(item.value)))
        return undefined
      const parts: string[] = []
      for (const item of node.items) {
        const value = flat(item.value)
        if (value === undefined) return undefined
        parts.push(value)
      }
      return `[${parts.join(', ')}]`
    }
    case 'call': {
      const parts: string[] = []
      for (const arg of node.args) {
        const value = flat(arg)
        if (value === undefined) return undefined
        parts.push(value)
      }
      return `${node.callee}(${parts.join(', ')})`
    }
  }
}

function commentBlock(comments: readonly string[], indent: string): string {
  return comments.map((line) => `${indent}${line}\n`).join('')
}

export function print(node: Node, indent: number, used: number, after: number): string {
  const single = flat(node)
  if (single !== undefined && used + single.length + after <= WIDTH) return single
  const inner = ' '.repeat(indent + 2)
  const close = ' '.repeat(indent)
  switch (node.kind) {
    case 'code':
      return node.text
    case 'object': {
      const lines = node.entries.map((entry) => {
        if (entry.value.kind === 'code' && entry.value.text === entry.key) {
          return `${commentBlock(entry.comments, inner)}${inner}${entry.key},\n`
        }
        const prefix = `${keyOf(entry.key)}: `
        const value = print(entry.value, indent + 2, indent + 2 + prefix.length, 1)
        return `${commentBlock(entry.comments, inner)}${inner}${prefix}${value},\n`
      })
      return `{\n${lines.join('')}${close}}`
    }
    case 'array': {
      const lines = node.items.map(
        (item) =>
          `${commentBlock(item.comments, inner)}${inner}${print(item.value, indent + 2, indent + 2, 1)},\n`,
      )
      return `[\n${lines.join('')}${close}]`
    }
    case 'call': {
      const [only] = node.args
      if (
        node.args.length === 1 &&
        only !== undefined &&
        (only.kind === 'object' || only.kind === 'array')
      ) {
        const forced = only.kind === 'object' ? { ...only, expand: true } : only
        return `${node.callee}(${print(forced, indent, WIDTH, 0)})`
      }
      const lines = node.args.map((arg) => `${inner}${print(arg, indent + 2, indent + 2, 1)},\n`)
      return `${node.callee}(\n${lines.join('')}${close})`
    }
  }
}
