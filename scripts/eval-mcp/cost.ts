import { Usage, type Tokens } from './provider.ts'

export interface Price {
  readonly input: number
  readonly output: number
  readonly cacheCreation: number
  readonly cacheRead: number
}

export type Prices = Readonly<Record<string, Price>>

const PRICE =
  /^([a-z0-9.-]+)=(\d+(?:\.\d{1,3})?)\/(\d+(?:\.\d{1,3})?)\/(\d+(?:\.\d{1,3})?)\/(\d+(?:\.\d{1,3})?)$/

export function pricesOf(text: string): Prices {
  const prices: Record<string, Price> = Object.create(null)
  for (const one of text.split(',')) {
    const match = PRICE.exec(one.trim())
    if (match === null) {
      throw new Usage(
        '--prices takes model=input/output/cache-write/cache-read in USD per million tokens with at most three decimals, comma-separated',
      )
    }
    const [, model = '', input, output, cacheCreation, cacheRead] = match
    const price = {
      input: Number(input),
      output: Number(output),
      cacheCreation: Number(cacheCreation),
      cacheRead: Number(cacheRead),
    }
    if (!Object.values(price).every(Number.isFinite)) {
      throw new Usage(`--prices gives ${model} a price that is not a finite number`)
    }
    if (model in prices) throw new Usage(`--prices names ${model} twice`)
    prices[model] = price
  }
  return prices
}

export function costOf(tokens: Tokens, price: Price): number {
  return (
    (tokens.input * price.input +
      tokens.output * price.output +
      tokens.cacheCreation * price.cacheCreation +
      tokens.cacheRead * price.cacheRead) /
    1_000_000
  )
}

export interface Measured {
  readonly pair: string
  readonly model: string
  readonly profile: string
  readonly usage: Tokens
  readonly elapsedMs: number
  readonly invalid: object | null
}

export interface Planned {
  readonly model: string
  readonly profile: string
  readonly trials: number
}

export interface Projection {
  readonly usd: number | null
  readonly minutes: number | null
  readonly unmeasured: readonly string[]
  readonly unpriced: readonly string[]
}

export function projectionOf(
  measured: readonly Measured[],
  planned: readonly Planned[],
  prices: Prices | null,
  concurrency: number,
): Projection {
  let usd = 0
  let ms = 0
  const unmeasured: string[] = []
  const unpriced = new Set<string>()
  for (const plan of planned.filter(({ trials }) => trials > 0)) {
    const tried = measured.filter((one) => one.model === plan.model && one.profile === plan.profile)
    const completed = new Set(tried.filter((one) => one.invalid === null).map((one) => one.pair))
    const mine = tried.filter((one) => completed.has(one.pair))
    if (mine.length === 0) {
      unmeasured.push(`${plan.model} ${plan.profile}`)
      continue
    }
    const mean = (pick: (one: Measured) => number) =>
      mine.reduce((total, one) => total + pick(one), 0) / completed.size
    const usage: Tokens = {
      input: mean((one) => one.usage.input),
      output: mean((one) => one.usage.output),
      cacheCreation: mean((one) => one.usage.cacheCreation),
      cacheRead: mean((one) => one.usage.cacheRead),
    }
    const price = prices?.[plan.model]
    if (price === undefined) unpriced.add(plan.model)
    else usd += plan.trials * costOf(usage, price)
    ms += plan.trials * mean((one) => one.elapsedMs)
  }
  return {
    usd: unmeasured.length === 0 && unpriced.size === 0 ? usd : null,
    minutes: unmeasured.length === 0 ? ms / Math.max(1, concurrency) / 60_000 : null,
    unmeasured,
    unpriced: [...unpriced],
  }
}
