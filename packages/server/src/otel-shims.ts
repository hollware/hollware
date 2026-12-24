type Context = object
type Carrier = Record<string, unknown>

const ROOT: Context = Object.freeze({})

const span = Object.freeze({
  setAttribute: () => span,
  setStatus: () => span,
  recordException: () => undefined,
  updateName: () => span,
  end: () => undefined,
})

const histogram = Object.freeze({ record: () => undefined })

export const SpanKind = Object.freeze({
  INTERNAL: 0,
  SERVER: 1,
  CLIENT: 2,
  PRODUCER: 3,
  CONSUMER: 4,
})

export const SpanStatusCode = Object.freeze({ UNSET: 0, OK: 1, ERROR: 2 })

export const context = Object.freeze({
  active: (): Context => ROOT,
  with: <A extends unknown[], R>(_context: Context, run: (...args: A) => R, ...args: A): R =>
    run(...args),
})

export const trace = Object.freeze({
  getTracer: () => Object.freeze({ startSpan: () => span }),
  setSpan: (parent: Context, _span: object): Context => parent,
  getSpanContext: (): undefined => undefined,
})

export const propagation = Object.freeze({
  extract: (parent: Context): Context => parent,
  inject: (): undefined => undefined,
})

export const metrics = Object.freeze({
  getMeterProvider: () =>
    Object.freeze({ getMeter: () => Object.freeze({ createHistogram: () => histogram }) }),
})

export const defaultTextMapSetter = Object.freeze({
  set: (carrier: Carrier, key: string, value: string): void => {
    carrier[key] = value
  },
})

export function isSpanContextValid(): boolean {
  return false
}
