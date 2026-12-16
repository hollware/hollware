import type { Violation } from './types.ts'

export type ToolEffect = 'read' | 'edit' | 'write' | 'destructive'

export type Hint = 'readOnlyHint' | 'destructiveHint' | 'idempotentHint' | 'openWorldHint'

export interface McpPrompt {
  name: string
  text: string
}

export interface McpSurface {
  path: string
  instructions: string
  tools: readonly Readonly<Record<string, unknown>>[]
  prompts: readonly McpPrompt[]
  effects: Readonly<Record<string, ToolEffect>>
}

export interface McpDirectoryInput {
  surfaces: readonly McpSurface[]
  maxBytes: number
  hints: Readonly<Record<string, Readonly<Partial<Record<Hint, boolean>>>>>
  references: Readonly<Record<string, readonly string[]>>
  listed: readonly string[]
}

const HINTS: readonly Hint[] = [
  'readOnlyHint',
  'destructiveHint',
  'idempotentHint',
  'openWorldHint',
]

const HINTS_OF: Readonly<Record<ToolEffect, Readonly<Record<Hint, boolean>>>> = {
  read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  edit: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  write: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  destructive: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
}

const RESULT_VERB = /\b(?:[Aa]nswers?|[Rr]eturns?)\b((?:(?!\b(?:[Aa]nswers?|[Rr]eturns?)\b)[^.])*)/g

const LEADING_RESULT = /^(?:Gets|Lists|Reads|Describes|Searches|Compares|Finds|Makes|The)\b([^.]*)/

const DELEGATED = /\bas `?([a-z][a-z0-9]*(?:_[a-z0-9]+)*)`? does\b/

const NEGATED = /(?:\b(?:not|never|nor)|n't)\s+$/i

const NOTHING = /^\s*(?:no|nothing|none)\b/

const CALLED =
  /(?:^|[.!?:;]\s+|\n\s*(?:[-*]\s+|\d+\.\s+)?)Call\s+`?([a-z][a-z0-9]*(?:_[a-z0-9]+)*)\b/g

const INVOKED = /\b(?:[Cc]all|[Ii]nvoke)\s+(`?)([a-z][a-z0-9]*(?:_[a-z0-9]+)*)\b/g

const USED = /\b(?:[Uu]se|[Rr]un)\s+(`?)([a-z][a-z0-9]*(?:_[a-z0-9]+)*)\b/g

const CODE_SPAN = /`([a-z][a-z0-9]*(?:_[a-z0-9]+)*)`/g

const SNAKE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g

const SENTENCE_START = /(?:^|[.!?]\s+|\n\s*(?:\d+\.\s+)?)([a-z][a-z0-9]*(?:_[a-z0-9]+)*)\b/g

const NOT_NAMES: ReadonlySet<string> = new Set([
  'a',
  'again',
  'an',
  'each',
  'it',
  'one',
  'that',
  'the',
  'them',
  'this',
])

const bytes = (text: string): number => new TextEncoder().encode(text).length

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function schemaTerms(schema: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) schemaTerms(item, into)
  } else if (isRecord(schema)) {
    for (const [key, value] of Object.entries(schema)) {
      if (key === 'enum' && Array.isArray(value)) {
        for (const item of value) if (typeof item === 'string') into.add(item)
      } else if (key === 'const' && typeof value === 'string') {
        into.add(value)
      } else if (key === 'properties' && isRecord(value)) {
        for (const name of Object.keys(value)) into.add(name)
        schemaTerms(value, into)
      } else if (key !== 'description' && key !== 'title') {
        schemaTerms(value, into)
      }
    }
  }
  return into
}

function words(term: string): string[] {
  return term
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '')
}

function sameWord(said: string, term: string): boolean {
  return (
    said === term ||
    said === `${term}s` ||
    said === `${term}es` ||
    (term.endsWith('y') && said === `${term.slice(0, -1)}ies`) ||
    term === `${said}s`
  )
}

function names(clause: string, terms: ReadonlySet<string>): boolean {
  const split = words(clause.replace(DELEGATED, ''))
  for (const term of terms) {
    const parts = words(term)
    if (parts.length === 0) continue
    for (let at = 0; at + parts.length <= split.length; at += 1) {
      if (parts.every((part, index) => sameWord(split[at + index] ?? '', part))) return true
    }
  }
  return false
}

function resultClauses(description: string): string[] {
  const clauses = [...description.matchAll(RESULT_VERB)]
    .filter((match) => !NEGATED.test(description.slice(0, match.index)))
    .map((match) => match[1] ?? '')
  const leading = LEADING_RESULT.exec(description)
  if (leading !== null) clauses.push(leading[1] ?? '')
  return clauses.filter((clause) => !NOTHING.test(clause))
}

const PROSE: ReadonlySet<string> = new Set(['description', 'title'])

function partOf(part: unknown, whole: unknown, documented: ReadonlySet<string>): boolean {
  if (Array.isArray(part) && Array.isArray(whole)) {
    return (
      part.length === whole.length && part.every((item, at) => partOf(item, whole[at], documented))
    )
  }
  if (!isRecord(part) || !isRecord(whole)) return part === whole
  return [...new Set([...Object.keys(part), ...Object.keys(whole)])].every((key) => {
    if (PROSE.has(key)) return true
    const mine = part[key]
    const theirs = whole[key]
    if (key === 'properties' && isRecord(mine) && isRecord(theirs)) {
      return Object.entries(mine).every(
        ([name, schema]) => name in theirs && partOf(schema, theirs[name], documented),
      )
    }
    if (key === 'required' && Array.isArray(mine) && Array.isArray(theirs)) {
      return mine.every((name) => theirs.includes(name))
    }
    if (key === 'enum' && Array.isArray(mine) && Array.isArray(theirs)) {
      return mine.every(
        (value) => theirs.includes(value) || (typeof value === 'string' && documented.has(value)),
      )
    }
    return partOf(mine, theirs, documented)
  })
}

interface Found {
  key: string
  amount: number
  message: string
}

interface Mention {
  name: string
  explicit: boolean
}

function mentions(body: string, known: ReadonlySet<string>, terms: ReadonlySet<string>): Mention[] {
  const found: Mention[] = []
  const explicit = new Set<number>()
  const add = (name: string, at: number): void => {
    if (explicit.has(at)) return
    explicit.add(at)
    found.push({ name, explicit: true })
  }
  const offset = (match: RegExpMatchArray, name: string): number =>
    (match.index ?? 0) + match[0].lastIndexOf(name)
  for (const match of body.matchAll(CALLED)) {
    const name = match[1] ?? ''
    if (!NOT_NAMES.has(name)) add(name, offset(match, name))
  }
  for (const match of body.matchAll(INVOKED)) {
    const name = match[2] ?? ''
    if (match[1] === '`' || name.includes('_') || known.has(name)) add(name, offset(match, name))
  }
  for (const match of body.matchAll(USED)) {
    const name = match[2] ?? ''
    const vocabulary = terms.has(name) && !known.has(name)
    if (known.has(name) || (!vocabulary && (match[1] === '`' || name.includes('_')))) {
      add(name, offset(match, name))
    }
  }
  const seen = new Set(explicit)
  const weak = (name: string, at: number): void => {
    if (seen.has(at)) return
    seen.add(at)
    found.push({ name, explicit: false })
  }
  for (const match of body.matchAll(CODE_SPAN)) {
    const name = match[1] ?? ''
    if (name.includes('_') || known.has(name)) weak(name, offset(match, name))
  }
  for (const match of body.matchAll(SNAKE)) weak(match[0], match.index ?? 0)
  for (const match of body.matchAll(SENTENCE_START)) {
    const name = match[1] ?? ''
    if (name.includes('_') || known.has(name)) weak(name, offset(match, name))
  }
  return found
}

function surfaceFindings(
  surface: McpSurface,
  known: ReadonlySet<string>,
  input: McpDirectoryInput,
): Found[] {
  const found: Found[] = []
  const add = (rule: string, subject: string, message: string, amount = 1): void => {
    found.push({ key: `${surface.path} ${rule} ${subject}`, amount, message })
  }
  const instructionBytes = bytes(surface.instructions)
  if (instructionBytes > input.maxBytes) {
    add(
      'size',
      'instructions',
      `the instructions take ${instructionBytes} bytes, over ${input.maxBytes}: a client may cut them, so say less or move detail into the tools`,
      instructionBytes,
    )
  }
  const counted = new Map<string, number>()
  const titles = new Map<string, number>()
  for (const tool of surface.tools) {
    const name = text(tool['name'])
    const title = text(tool['title'])
    const description = text(tool['description'])
    counted.set(name, (counted.get(name) ?? 0) + 1)
    if (title !== '') titles.set(title, (titles.get(title) ?? 0) + 1)
    const descriptionBytes = bytes(description)
    if (descriptionBytes > input.maxBytes) {
      add(
        'size',
        name,
        `the description takes ${descriptionBytes} bytes, over ${input.maxBytes}: a client may cut it`,
        descriptionBytes,
      )
    }
    if (title.trim() === '') add('title', name, 'has no title for a person to read')
    const annotations = isRecord(tool['annotations']) ? tool['annotations'] : {}
    const effect = surface.effects[name]
    if (effect === undefined) {
      add('effect', name, 'has no effect to hold its hints to')
    } else {
      const expected = { ...HINTS_OF[effect], ...input.hints[`${surface.path} ${name}`] }
      for (const hint of HINTS) {
        const value = annotations[hint]
        if (value === expected[hint]) continue
        add(
          'hint',
          `${name} ${hint}`,
          typeof value === 'boolean'
            ? `its effect is ${effect}, so ${hint} must be ${expected[hint]}`
            : `does not say ${hint} as a boolean, and its effect is ${effect}: it must be ${expected[hint]}`,
        )
      }
    }
  }
  const byName = new Map(surface.tools.map((tool) => [text(tool['name']), tool]))
  const delegateOf = (name: string): string | undefined => {
    const clauses = resultClauses(text(byName.get(name)?.['description']))
    for (const clause of clauses) {
      const delegated = DELEGATED.exec(clause)?.[1]
      if (delegated !== undefined) return delegated
    }
    return undefined
  }
  const namesOwn = (name: string): boolean => {
    const tool = byName.get(name)
    const outputs = schemaTerms(tool?.['outputSchema'], new Set())
    return resultClauses(text(tool?.['description'])).some((clause) => names(clause, outputs))
  }
  for (const [name, tool] of byName) {
    const clauses = resultClauses(text(tool['description']))
    if (clauses.length === 0) {
      add(
        'returns',
        name,
        'the description does not say what the tool answers: say it with "answers" or "returns", or start with what it gets',
      )
      continue
    }
    const delegated = delegateOf(name)
    let answered = namesOwn(name)
    if (delegated === name) {
      add(
        'delegates',
        name,
        'the description answers as the tool itself does, which says nothing: name a field or an outcome of its outputSchema',
      )
    } else if (delegated !== undefined) {
      const target = byName.get(delegated)
      if (target === undefined) {
        add(
          'delegates',
          name,
          `the description answers as ${delegated} does, but ${surface.path} lists no ${delegated}: an agent here cannot read what it answers`,
        )
      } else if (
        !partOf(
          tool['outputSchema'],
          target['outputSchema'],
          new Set(text(tool['description']).match(/\b[a-z][a-z0-9_]*\b/g)),
        )
      ) {
        add(
          'delegates',
          name,
          `the description answers as ${delegated} does, but its outputSchema is neither that of ${delegated} nor a part of it whose other outcomes it names`,
        )
      } else {
        const chain = [name]
        let current: string | undefined = delegated
        while (current !== undefined && !chain.includes(current)) {
          chain.push(current)
          if (namesOwn(current)) break
          const next = delegateOf(current)
          current = next !== undefined && byName.has(next) ? next : undefined
        }
        if (current !== undefined && chain.indexOf(current) < chain.length - 1) {
          add(
            'delegates',
            name,
            `the description answers as ${delegated} does, and ${[...chain, current].join(' answers as ')} does: a cycle names nothing`,
          )
        } else if (current !== undefined && namesOwn(current)) {
          answered = true
        }
      }
    }
    if (!answered && delegated !== name) {
      add(
        'returns',
        name,
        'the description says it answers, but names nothing of what it answers: name a field or an outcome of its outputSchema',
      )
    }
  }
  for (const [name, count] of counted) {
    if (count > 1) add('duplicate', name, `the name ${name} is listed ${count} times`)
  }
  for (const [title, count] of titles) {
    if (count > 1) add('duplicate', title, `the title "${title}" is listed ${count} times`)
  }
  const tools = new Set(counted.keys())
  const terms = schemaTerms(
    surface.tools.flatMap((tool) => [tool['inputSchema'], tool['outputSchema']]),
    new Set(),
  )
  for (const prompt of surface.prompts) {
    const promptBytes = bytes(prompt.text)
    if (promptBytes > input.maxBytes) {
      add(
        'size',
        `prompt:${prompt.name}`,
        `the prompt takes ${promptBytes} bytes, over ${input.maxBytes}: a client may cut it`,
        promptBytes,
      )
    }
  }
  const texts = [
    { where: 'instructions', said: 'the instructions name', body: surface.instructions },
    ...surface.prompts.map((prompt) => ({
      where: `prompt:${prompt.name}`,
      said: `the prompt ${prompt.name} names`,
      body: prompt.text,
    })),
    ...surface.tools.map((tool) => ({
      where: `description:${text(tool['name'])}`,
      said: `the description of ${text(tool['name'])} names`,
      body: text(tool['description']),
    })),
  ]
  for (const { where, said, body } of texts) {
    const unlisted = new Map<string, number>()
    const meant = new Set(input.references[`${surface.path} ${where}`] ?? [])
    const named = new Set<string>()
    for (const mention of mentions(body, known, terms)) {
      if (tools.has(mention.name)) continue
      if (meant.has(mention.name) && known.has(mention.name)) {
        named.add(mention.name)
        continue
      }
      if (!mention.explicit && (terms.has(mention.name) || !known.has(mention.name))) continue
      unlisted.set(mention.name, (unlisted.get(mention.name) ?? 0) + 1)
    }
    for (const name of meant) {
      if (named.has(name)) continue
      add(
        'stale-reference',
        `${where} ${name}`,
        known.has(name) && !tools.has(name)
          ? `${said} ${name} no longer: remove it from the references, so they only shrink`
          : `${name} is set as a tool of another surface, but ${known.has(name) ? `${surface.path} lists it itself` : 'no surface lists it'}: remove it from the references`,
      )
    }
    for (const [name, count] of unlisted) {
      for (let at = 0; at < count; at += 1) {
        add(
          'unlisted',
          `${where} ${name}`,
          `${said} ${name} as a tool, but ${surface.path} lists no such tool`,
        )
      }
    }
  }
  return found
}

const ALLOWANCE = /^(.+?) (?:×([1-9]\d*)|≤([1-9]\d*))$/

interface Allowance {
  count: number | undefined
  bytes: number | undefined
}

export function checkMcpDirectory(input: McpDirectoryInput): Violation[] {
  const known = new Set(
    input.surfaces.flatMap((surface) => [
      ...surface.tools.map((tool) => text(tool['name'])),
      ...Object.keys(surface.effects),
    ]),
  )
  const violations: Violation[] = []
  const stale = (message: string): void => {
    violations.push({
      rule: 'mcp-directory/stale-exception',
      file: 'tests/guards/exceptions.ts',
      message: `MCP_DIRECTORY: ${message}`,
    })
  }
  const allowed = new Map<string, Allowance>()
  for (const value of input.listed) {
    const match = ALLOWANCE.exec(value)
    if (match?.[1] === undefined) {
      stale(
        `"${value}" says neither how many times it holds nor up to how many bytes: end it with ×<count> or ≤<bytes>`,
      )
      continue
    }
    const key = match[1].trim().replace(/\s+/g, ' ')
    const size = key.split(' ')[1] === 'size'
    if (size && match[3] === undefined) {
      stale(`"${value}" holds a size to a count: end it with ≤<bytes>`)
      continue
    }
    if (!size && match[2] === undefined) {
      stale(`"${value}" holds a finding to bytes: end it with ×<count>`)
      continue
    }
    if (allowed.has(key)) {
      stale(`"${key}" is listed twice: keep one entry`)
      continue
    }
    allowed.set(key, {
      count: match[2] === undefined ? undefined : Number(match[2]),
      bytes: match[3] === undefined ? undefined : Number(match[3]),
    })
  }
  const seen = new Map<string, { count: number; amount: number }>()
  const knownTools = new Set(
    input.surfaces.flatMap((surface) =>
      surface.tools.map((tool) => `${surface.path} ${text(tool['name'])}`),
    ),
  )
  const knownTexts = new Set(
    input.surfaces.flatMap((surface) => [
      `${surface.path} instructions`,
      ...surface.prompts.map((prompt) => `${surface.path} prompt:${prompt.name}`),
      ...surface.tools.map((tool) => `${surface.path} description:${text(tool['name'])}`),
    ]),
  )
  for (const key of Object.keys(input.references)) {
    if (knownTexts.has(key)) continue
    violations.push({
      rule: 'mcp-directory/stale-reference',
      file: key.split(' ')[0] ?? key,
      message: `${key}: no text of that name is listed any longer: remove it from the references`,
    })
  }
  for (const key of Object.keys(input.hints)) {
    if (knownTools.has(key)) continue
    violations.push({
      rule: 'mcp-directory/stale-hint',
      file: key.split(' ')[0] ?? key,
      message: `${key}: the hints set for it name no tool of that surface`,
    })
  }
  for (const surface of input.surfaces) {
    for (const found of surfaceFindings(surface, known, input)) {
      const before = seen.get(found.key) ?? { count: 0, amount: 0 }
      const now = { count: before.count + 1, amount: Math.max(before.amount, found.amount) }
      seen.set(found.key, now)
      const allowance = allowed.get(found.key)
      if (allowance?.bytes !== undefined && found.amount <= allowance.bytes) continue
      if (allowance?.count !== undefined && now.count <= allowance.count) continue
      const [rule = '', ...subject] = found.key.slice(surface.path.length + 1).split(' ')
      let beyond = ''
      if (allowance?.bytes !== undefined) {
        beyond = `, over the ${allowance.bytes} bytes MCP_DIRECTORY allows`
      } else if (allowance?.count !== undefined) {
        beyond = `, more often than the ${allowance.count} times MCP_DIRECTORY allows`
      }
      violations.push({
        rule: `mcp-directory/${rule}`,
        file: surface.path,
        message: `${subject.join(' ')}: ${found.message}${beyond}`,
      })
    }
  }
  for (const [key, allowance] of allowed) {
    const found = seen.get(key)
    if (found === undefined) {
      stale(`"${key}" holds no longer: remove it, so the list only shrinks`)
    } else if (allowance.count !== undefined && found.count < allowance.count) {
      stale(
        `"${key}" holds ${found.count} times, not ${allowance.count}: lower its count to ${found.count}`,
      )
    } else if (allowance.bytes !== undefined && found.amount < allowance.bytes) {
      stale(
        `"${key}" takes ${found.amount} bytes, not ${allowance.bytes}: lower its bytes to ${found.amount}`,
      )
    }
  }
  return violations
}
