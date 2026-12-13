import { sha256Hex } from '../contracts/hash.ts'
import { DEFAULT_SECTION_SPLIT } from '../config/constants.ts'

export interface Section {
  readonly heading: string | null
  readonly level: number
  readonly markdown: string
  readonly mdStart: number
  readonly mdEnd: number
  readonly nodeStart: number
  readonly nodeEnd: number
}

export interface SplitMarkdown {
  readonly head: string
  readonly sections: readonly Section[]
}

export interface SplitOptions {
  readonly split?: number
}

export interface SectionSource {
  readonly document: { readonly nodes: readonly unknown[] }
  readonly lineOffset: number
  readonly blockLines: readonly number[]
}

const HEADING = /^h([1-6])$/

function lineStarts(text: string): number[] {
  const starts = [0]
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at)
    if (code === 10) {
      starts.push(at + 1)
    } else if (code === 13) {
      if (text.charCodeAt(at + 1) === 10) at++
      starts.push(at + 1)
    }
  }
  return starts
}

function textOf(nodes: readonly unknown[]): string {
  let text = ''
  for (const node of nodes) {
    if (typeof node === 'string') text += node
    else if (Array.isArray(node)) text += textOf(node.slice(2))
  }
  return text
}

interface Cut {
  readonly node: number
  readonly level: number
  readonly heading: string
  readonly line: number
}

function cutsOf(parsed: SectionSource, split: number): Cut[] {
  const cuts: Cut[] = []
  parsed.document.nodes.forEach((node, index) => {
    if (!Array.isArray(node)) return
    const level = HEADING.exec(String(node[0]))?.[1]
    if (level === undefined || Number(level) > split) return
    const line = parsed.blockLines[index] ?? Number.NaN
    cuts.push({ node: index, level: Number(level), heading: textOf(node.slice(2)), line })
  })
  return cuts
}

export function splitSections(
  markdown: string,
  parsed: SectionSource,
  options: SplitOptions,
): SplitMarkdown {
  const { document, lineOffset } = parsed
  const shift = markdown.charCodeAt(0) === 0xfeff ? 1 : 0
  const source = markdown.slice(shift)
  const starts = lineStarts(source)
  const offsetOf = (line: number) => (starts[line] ?? source.length) + shift
  const bodyStart = lineOffset === 0 ? shift : offsetOf(lineOffset + 1)
  const cuts = cutsOf(parsed, options.split ?? DEFAULT_SECTION_SPLIT)
  const bounds = cuts.map((cut) => offsetOf(lineOffset + cut.line))
  const sections: Section[] = []
  const firstCut = bounds[0] ?? markdown.length
  if (firstCut > bodyStart) {
    sections.push({
      heading: null,
      level: 0,
      markdown: markdown.slice(bodyStart, firstCut),
      mdStart: bodyStart,
      mdEnd: firstCut,
      nodeStart: 0,
      nodeEnd: cuts[0]?.node ?? document.nodes.length,
    })
  }
  cuts.forEach((cut, index) => {
    const start = bounds[index] ?? markdown.length
    const end = bounds[index + 1] ?? markdown.length
    sections.push({
      heading: cut.heading,
      level: cut.level,
      markdown: markdown.slice(start, end),
      mdStart: start,
      mdEnd: end,
      nodeStart: cut.node,
      nodeEnd: cuts[index + 1]?.node ?? document.nodes.length,
    })
  })
  return { head: markdown.slice(0, bodyStart), sections }
}

export function joinSections(split: {
  readonly head: string
  readonly sections: readonly Pick<Section, 'markdown'>[]
}): string {
  return split.head + split.sections.map((section) => section.markdown).join('')
}

export function sectionHash(section: Pick<Section, 'markdown'>): Promise<string> {
  return sha256Hex(section.markdown)
}
