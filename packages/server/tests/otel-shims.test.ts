import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'
import * as shims from '../src/otel-shims.ts'

const sdk = dirname(fileURLToPath(import.meta.resolve('@modelcontextprotocol/server')))

const importedNames = (): string[] =>
  readdirSync(sdk)
    .filter((name) => name.endsWith('.mjs'))
    .flatMap((name) =>
      [
        ...readFileSync(join(sdk, name), 'utf8').matchAll(
          /import\s*\{([^}]*)\}\s*from\s*["']@opentelemetry\/api["']/g,
        ),
      ].flatMap((match) => (match[1] ?? '').split(',').map((part) => part.trim())),
    )
    .filter((part) => part !== '')
    .sort()

describe('the OpenTelemetry API the MCP SDK gets from @hollware/server/otel-shims', () => {
  it('answers every name the SDK imports, and no other', () => {
    expect(Object.keys(shims).sort()).toStrictEqual(importedNames())
    expect(importedNames()).toStrictEqual([
      'SpanKind',
      'SpanStatusCode',
      'context',
      'defaultTextMapSetter',
      'isSpanContextValid',
      'metrics',
      'propagation',
      'trace',
    ])
  })

  it('answers every method the SDK calls on them and on a span', () => {
    const targets: Readonly<Record<string, object>> = {
      context: shims.context,
      metrics: shims.metrics,
      propagation: shims.propagation,
      span: shims.trace.getTracer().startSpan(),
      trace: shims.trace,
    }
    const calls = readdirSync(sdk)
      .filter((name) => name.endsWith('.mjs'))
      .map((name) => readFileSync(join(sdk, name), 'utf8'))
      .filter((text) => text.includes('@opentelemetry/api'))
      .flatMap((text) => [...text.matchAll(/\b(context|metrics|propagation|span|trace)\.(\w+)\(/g)])
      .map(([, target = '', method = '']) => ({ target, method }))
    expect([...new Set(calls.map((call) => call.target))].sort()).toEqual([
      'context',
      'metrics',
      'propagation',
      'span',
      'trace',
    ])
    expect(
      calls.filter(
        ({ target, method }) => typeof Reflect.get(targets[target] ?? {}, method) !== 'function',
      ),
    ).toEqual([])
  })

  it('runs what the SDK wraps in a context, with its arguments, and answers what it answers', () => {
    const parent = shims.context.active()
    const traced = shims.trace.setSpan(
      shims.propagation.extract(parent),
      shims.trace.getTracer().startSpan(),
    )
    expect(traced).toBe(parent)
    expect(shims.context.with(traced, (a: number, b: number) => a + b, 2, 3)).toBe(5)
    expect(shims.trace.getSpanContext()).toBeUndefined()
    expect(shims.isSpanContextValid()).toBe(false)
  })

  it('records nothing for a span or a duration, and writes a header the SDK sets', () => {
    const span = shims.trace.getTracer().startSpan()
    expect(span.setAttribute()).toBe(span)
    expect(span.setStatus()).toBe(span)
    expect(span.updateName()).toBe(span)
    expect(span.end()).toBeUndefined()
    const histogram = shims.metrics.getMeterProvider().getMeter().createHistogram()
    expect(histogram.record()).toBeUndefined()
    const carrier: Record<string, unknown> = {}
    shims.defaultTextMapSetter.set(carrier, 'traceparent', '00-x')
    expect(carrier).toStrictEqual({ traceparent: '00-x' })
    expect(shims.SpanStatusCode.ERROR).toBe(2)
    expect([shims.SpanKind.SERVER, shims.SpanKind.CLIENT]).toStrictEqual([1, 2])
  })
})
