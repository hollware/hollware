import type { ComarkPlugin, MarkdownDocument } from 'comark'
import type * as Yaml from 'js-yaml'
import { LEFT_OUT_TAG, LINE_KEY, OPEN_KEY, RAW_HTML_PREFIX } from './policy.ts'

interface Token {
  type: string
  tag: string
  nesting: number
  attrs: [string, string][] | null
  map: [number, number] | null
  hidden: boolean
  content: string
  children: Token[] | null
}

interface CoreState {
  src: string
  tokens: Token[]
  Token: new (type: string, tag: string, nesting: number) => Token
}

interface InlineState {
  pos: number
  src: string
  tokens: Token[]
}

interface MarkdownIt {
  set(options: { html: boolean }): unknown
  validateLink: (url: string) => boolean
  linkify: { test: (text: string) => boolean }
  block: { ruler: { disable(name: string): unknown } }
  inline: {
    ruler: { at(name: string, rule: (state: InlineState, silent: boolean) => boolean): unknown }
  }
  core: { ruler: { push(name: string, rule: (state: CoreState) => void): unknown } }
}

const LINE_TOKENS: ReadonlySet<string> = new Set([
  'paragraph_open',
  'heading_open',
  'blockquote_open',
  'bullet_list_open',
  'ordered_list_open',
  'list_item_open',
  'table_open',
  'thead_open',
  'tbody_open',
  'tr_open',
])

const OPEN_TOKENS: ReadonlySet<string> = new Set(['mdc_block_open', 'mdc_block_shorthand'])

const TAG_NAME = /^\s*<\/?([A-Za-z][A-Za-z0-9-]*)/
const DECLARATION = /^\s*<!([A-Za-z]+)/

function rawHtmlName(content: string): string {
  const tag = TAG_NAME.exec(content)?.[1]
  if (tag !== undefined) return tag.toLowerCase()
  const start = content.trimStart()
  if (start.startsWith('<!--')) return '!--'
  if (start.startsWith('<![CDATA[')) return '![cdata['
  const declaration = DECLARATION.exec(start)?.[1]
  return declaration === undefined ? '?' : `!${declaration.toLowerCase()}`
}

function skipSpaces(text: string, from: number): number {
  let at = from
  while (text[at] === ' ' || text[at] === '\t') at++
  return at
}

function closingBracket(text: string, open: number): number {
  let depth = 0
  for (let at = open + 1; at < text.length; at++) {
    const char = text[at]
    if (char === '\\') {
      at++
    } else if (char === '[') {
      depth++
    } else if (char === ']') {
      if (depth === 0) return at
      depth--
    }
  }
  return -1
}

function closingBrace(text: string, open: number): number {
  let depth = 0
  for (let at = open + 1; at < text.length; at++) {
    const char = text[at]
    if (char === '\\') {
      at++
    } else if (char === '"' || char === "'" || char === '`') {
      let end = at + 1
      while (end < text.length && text[end] !== char) end += text[end] === '\\' ? 2 : 1
      if (end >= text.length) return -1
      at = end
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      if (depth === 0) return at
      depth--
    }
  }
  return -1
}

function openTail(line: string): string {
  const fence = line.indexOf('::')
  if (fence === -1) return ''
  let at = fence
  while (line[at] === ':') at++
  at = skipSpaces(line, at)
  const name = /^[A-Za-z$][$\w.-]*/.exec(line.slice(at))
  if (name === null) return ''
  at = skipSpaces(line, at + name[0].length)
  if (line[at] === '[') {
    const close = closingBracket(line, at)
    if (close === -1) return ''
    at = skipSpaces(line, close + 1)
  }
  if (line[at] === '{') {
    const close = closingBrace(line, at)
    if (close === -1) return ''
    at = skipSpaces(line, close + 1)
  }
  return line.slice(at).trim()
}

function leadsTightItem(token: Token, previous: Token | undefined): boolean {
  return (
    token.type === 'paragraph_open' &&
    token.hidden &&
    previous?.type === 'list_item_open' &&
    previous.map?.[0] === token.map?.[0]
  )
}

function rewriteTokens(state: CoreState): void {
  const { tokens } = state
  const leftOut: [string, string, string, string][] = []
  let lines: string[] | undefined
  let blockTag = 'p'
  let blockLine = 0
  let kept = 0
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]
    if (token === undefined || token.type === 'reference') continue
    if (token.map !== null) blockLine = token.map[0]
    if (token.nesting === 1 && token.tag !== '') blockTag = token.tag
    if (token.type === 'html_block') {
      const raw = new state.Token(
        'hollware_raw_html',
        RAW_HTML_PREFIX + rawHtmlName(token.content),
        0,
      )
      if (token.map !== null) raw.attrs = [[LINE_KEY, String(token.map[0])]]
      tokens[kept++] = raw
      continue
    }
    if (token.type === 'inline' && token.children !== null) {
      const { children } = token
      let line = blockLine
      for (let child = 0; child < children.length; child++) {
        const inner = children[child]
        if (inner === undefined) continue
        if (inner.type === 'html_inline') {
          children[child] = new state.Token(
            'mdc_inline_component',
            RAW_HTML_PREFIX + rawHtmlName(inner.content),
            0,
          )
        } else if (inner.type === 'mdc_inline_props') {
          const given = inner.attrs !== null && inner.attrs.length > 0
          inner.attrs ??= []
          inner.attrs.push([`$p${leftOut.length}`, '1'])
          leftOut.push([String(line), blockTag, given ? '1' : '0', inner.content])
        } else if (inner.type === 'softbreak' || inner.type === 'hardbreak') {
          line++
        }
      }
    } else if (token.map !== null && token.nesting >= 0) {
      const key = OPEN_TOKENS.has(token.type)
        ? OPEN_KEY
        : LINE_TOKENS.has(token.type) && !leadsTightItem(token, tokens[kept - 1])
          ? LINE_KEY
          : undefined
      if (key !== undefined) {
        token.attrs ??= []
        token.attrs.push([key, String(token.map[0])])
      }
      if (token.type === 'mdc_block_open') {
        lines ??= state.src.split('\n')
        const tail = openTail(lines[token.map[0]] ?? '')
        if (tail !== '') leftOut.push([String(token.map[0]), token.tag, '0', tail])
      }
    }
    tokens[kept++] = token
  }
  tokens.length = kept
  if (leftOut.length > 0) {
    const list = new state.Token('hollware_left_out', LEFT_OUT_TAG, 0)
    list.attrs = leftOut.map((entry, id) => [`$p${id}`, entry.join('\u0000')])
    tokens.push(list)
  }
}

function keepPropsText(md: MarkdownIt): void {
  const rules: unknown = Reflect.get(md.inline.ruler, '__rules__')
  const rule: unknown = Array.isArray(rules)
    ? rules.find(
        (entry: unknown) =>
          typeof entry === 'object' &&
          entry !== null &&
          Reflect.get(entry, 'name') === 'comark_inline_props',
      )
    : undefined
  const original: unknown =
    typeof rule === 'object' && rule !== null ? Reflect.get(rule, 'fn') : undefined
  if (typeof original !== 'function') {
    throw new Error('Comark no longer has the inline rule `comark_inline_props`')
  }
  md.inline.ruler.at('comark_inline_props', (state, silent) => {
    const start = state.pos
    const matched = Reflect.apply(original, undefined, [state, silent]) === true
    if (matched && !silent) {
      const token = state.tokens[state.tokens.length - 1]
      if (token?.type === 'mdc_inline_props') token.content = state.src.slice(start, state.pos)
    }
    return matched
  })
}

const LINK_HINT = /@|\/\//

function readAsHollware(md: MarkdownIt): void {
  md.set({ html: true })
  md.validateLink = () => true
  const test = md.linkify.test.bind(md.linkify)
  md.linkify.test = (text) => LINK_HINT.test(text) && test(text)
  md.block.ruler.disable('comark_block_yaml')
}

function hollwareMarkdownIt(md: MarkdownIt): void {
  readAsHollware(md)
  keepPropsText(md)
  md.core.ruler.push('hollware', rewriteTokens)
}

function formattingMarkdownIt(md: MarkdownIt): void {
  readAsHollware(md)
  md.core.ruler.push('hollware_references', (state) => {
    state.tokens = state.tokens.filter((token) => token.type !== 'reference')
  })
}

const hollware: ComarkPlugin = { name: 'hollware', markdownItPlugins: [hollwareMarkdownIt] }

const formatting: ComarkPlugin = {
  name: 'hollware-format',
  markdownItPlugins: [formattingMarkdownIt],
}

export interface Parser {
  splitFrontmatter(markdown: string): { content: string; data: unknown }
  parseBody(markdown: string): Promise<MarkdownDocument>
}

const FENCE = '---'

function frontmatterSplitter(
  yaml: Pick<typeof Yaml, 'loadAll' | 'JSON_SCHEMA' | 'YAMLException'>,
): Parser['splitFrontmatter'] {
  return (markdown) => {
    if (!markdown.startsWith(FENCE)) return { content: markdown, data: {} }
    const end = markdown.indexOf(`\n${FENCE}`)
    if (end === -1) return { content: markdown, data: {} }
    const crlf = markdown[end - 1] === '\r' ? 1 : 0
    const text = markdown.slice(FENCE.length + 1, end - crlf)
    if (text === '') return { content: markdown, data: {} }
    const documents = yaml.loadAll(text, { schema: yaml.JSON_SCHEMA })
    if (documents.length > 1) {
      throw new yaml.YAMLException('expected a single document in the stream, but found more')
    }
    return {
      content: markdown.slice(end + FENCE.length + 1 + crlf),
      data: documents[0] ?? {},
    }
  }
}

async function createParser(own: ComarkPlugin): Promise<Parser> {
  const { createMarkdownParser } = await import('comark/core')
  const { loadAll, JSON_SCHEMA, YAMLException } = await import('js-yaml')
  const { default: components } = await import('comark/plugins/components')
  const { default: attributes } = await import('comark/plugins/attributes')
  const { default: taskList } = await import('comark/plugins/task-list')
  const { default: alert } = await import('comark/plugins/alert')
  const { default: linkify } = await import('comark/plugins/linkify')
  const parse = createMarkdownParser({
    headingIds: false,
    plugins: [components(), attributes(), taskList(), linkify({ fuzzyLink: false }), own, alert()],
  })
  return {
    splitFrontmatter: frontmatterSplitter({ loadAll, JSON_SCHEMA, YAMLException }),
    parseBody: (markdown) => parse(markdown),
  }
}

let parser: Promise<Parser> | undefined
let formatParser: Promise<Parser> | undefined

export function getParser(): Promise<Parser> {
  parser ??= createParser(hollware).catch((error: unknown) => {
    parser = undefined
    throw error
  })
  return parser
}

export function getFormatParser(): Promise<Parser> {
  formatParser ??= createParser(formatting).catch((error: unknown) => {
    formatParser = undefined
    throw error
  })
  return formatParser
}
