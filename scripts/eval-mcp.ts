import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { costOf, pricesOf, projectionOf, type Prices, type Projection } from './eval-mcp/cost.ts'
import {
  canonical,
  changeOf,
  contentOf,
  instantiate,
  judge,
  PROFILES,
  seedOf,
  sideEffectsOf,
  snapshot,
  targetEffectsOf,
  Unverifiable,
  watchedOf,
  type Profile,
  type SiteState,
  type Task,
} from './eval-mcp/judge.ts'
import { isUnanswered, type ListedTool, type Mcp } from './eval-mcp/mcp.ts'
import {
  added,
  claude,
  clientOptions,
  describe,
  Failed,
  failureOf,
  MODEL_PARAMS,
  NO_TOKENS,
  readKey,
  redacted,
  Refusal,
  retried,
  RETRY,
  sameModel,
  sleeping,
  toolsOf,
  Usage,
  type Accounted,
  type Category,
  type Failure,
  type Messaging,
  type Model,
  type Step,
  type Tokens,
  type ToolCall,
  type ToolResult,
} from './eval-mcp/provider.ts'
import {
  ALPHA,
  BOOTSTRAP,
  certify,
  clustered,
  discordanceOf,
  ESTIMAND,
  planOf,
  tasksNeeded,
  type Decision,
  type Discordance,
  type Interval,
  type Plan,
} from './eval-mcp/stats.ts'

export { instantiate, PROFILES, type Profile, type Task } from './eval-mcp/judge.ts'

export const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const

export const RUNS = 3

export const MARGIN = 0.05

export const CALLS_REGRESSION = 0.1

export const GATES = { success: 0.8, definitionShare: 0.15, maxTurns: 24 } as const

export const EXCLUSION = { maxShare: 0.1 } as const

export const RETRIAL = { attempts: 3 } as const

export const PILOT = { tasks: 10, runs: 1 } as const

export const RETRYABLE: ReadonlySet<Category> = new Set([
  'rate_limited',
  'overloaded',
  'server_error',
  'transport',
  'model_mismatch',
  'mcp_unanswered',
  'unverifiable',
])

export const ESTIMATE = 'estimate: characters / 4'

export const COUNTED = 'count_tokens'

export interface Definitions {
  readonly tokens: number
  readonly method: typeof ESTIMATE | typeof COUNTED
}

export type Counter = (model: string, tools: readonly ListedTool[]) => Promise<Definitions>

export function tokensOf(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4)
}

export const estimated: Counter = async (_model, tools) => ({
  tokens: tokensOf(tools),
  method: ESTIMATE,
})

const sha256 = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')

export function retriesOf(calls: readonly Pick<ToolCall, 'name' | 'input'>[]): number {
  const seen = new Set<string>()
  let retries = 0
  for (const call of calls) {
    const key = `${call.name} ${canonical(call.input)}`
    if (seen.has(key)) retries += 1
    seen.add(key)
  }
  return retries
}

export function operationsOf(call: Pick<ToolCall, 'input'>): number {
  for (const list of ['patches', 'reads']) {
    const listed = call.input[list]
    if (Array.isArray(listed)) return listed.length
  }
  return 1
}

export function systemOf(instructions: string): string {
  return [
    'You edit a Hollware site through the MCP tools you are given. Do the task, then stop calling tools.',
    instructions,
  ]
    .filter((line) => line !== '')
    .join('\n\n')
}

export interface Received {
  readonly system: string
  readonly prompt: string
  readonly tools: readonly ListedTool[]
}

export function receivedOf(model: string, received: Received): string {
  return sha256({ model, params: MODEL_PARAMS, ...received })
}

export type Outcome =
  | { readonly kind: 'done' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'invalid'; readonly stage: 'provider'; readonly failure: Failure }
  | {
      readonly kind: 'invalid'
      readonly stage: 'mcp'
      readonly failure: Failure
      readonly unresolved: boolean
    }

export interface Driven {
  readonly turns: number
  readonly calls: number
  readonly operations: number
  readonly errors: number
  readonly retries: number
  readonly transcriptTokens: number
  readonly usage: Tokens
  readonly attempts: number
  readonly providerMs: number
  readonly served: readonly string[]
  readonly outcome: Outcome
}

export async function drive(
  mcp: Mcp,
  model: Model,
  received: Received,
  requested: string,
  onUsage: (model: string, usage: Tokens) => void = () => {},
): Promise<Driven> {
  const steps: Step[] = []
  const made: ToolCall[] = []
  const served: string[] = []
  let turns = 0
  let errors = 0
  let usage = NO_TOKENS
  let attempts = 0
  let providerMs = 0
  let outcome: Outcome = { kind: 'done' }
  const account = (accounted: Accounted) => {
    usage = added(usage, accounted.usage ?? NO_TOKENS)
    onUsage(requested, accounted.usage ?? NO_TOKENS)
    attempts += accounted.attempts ?? 0
    providerMs += accounted.elapsedMs ?? 0
    if (accounted.served !== undefined) served.push(accounted.served)
  }
  turns: for (let turn = 0; turn < GATES.maxTurns; turn += 1) {
    let reply
    try {
      reply = await model({ ...received, steps })
    } catch (error) {
      if (error instanceof Refusal) {
        turns += 1
        account(error.accounted)
        outcome = { kind: 'refused' }
      } else if (error instanceof Failed) {
        account(error.accounted)
        outcome = { kind: 'invalid', stage: 'provider', failure: error.failure }
      } else {
        throw error
      }
      break
    }
    turns += 1
    account(reply)
    if (reply.served !== undefined && !sameModel(requested, reply.served)) {
      outcome = {
        kind: 'invalid',
        stage: 'provider',
        failure: { category: 'model_mismatch', status: null },
      }
      break
    }
    if (reply.calls.length === 0) break
    steps.push({ kind: 'calls', calls: reply.calls, raw: reply.raw })
    const results: ToolResult[] = []
    for (const call of reply.calls) {
      made.push(call)
      let answer
      try {
        answer = await mcp.call(call.name, call.input)
      } catch (error) {
        if (!isUnanswered(error)) throw error
        outcome = {
          kind: 'invalid',
          stage: 'mcp',
          failure: failureOf(error),
          unresolved: error.unresolved,
        }
        break turns
      }
      if (answer.isError) errors += 1
      results.push({ id: call.id, output: redacted(answer.output), isError: answer.isError })
    }
    steps.push({ kind: 'results', results })
  }
  return {
    turns,
    calls: made.length,
    operations: made.reduce((total, call) => total + operationsOf(call), 0),
    errors,
    retries: retriesOf(made),
    transcriptTokens: tokensOf(steps.map((step) => (step.kind === 'calls' ? step.calls : step))),
    usage,
    attempts,
    providerMs,
    served,
    outcome,
  }
}

export interface TrialKey {
  readonly pair: string
  readonly model: string
  readonly task: string
  readonly run: number
  readonly profile: Profile
}

export interface Sandbox {
  readonly mcp: Mcp
  readonly reader: Mcp
}

export type Provision = (trial: TrialKey) => Promise<Sandbox>

export type Stage = 'setup' | 'provider' | 'mcp' | 'verification'

export interface Trial extends TrialKey {
  readonly attempt: number
  readonly order: number
  readonly first: boolean
  readonly site: string | null
  readonly received: string | null
  readonly status: 'passed' | 'failed' | 'invalid'
  readonly reasons: readonly string[]
  readonly sideEffects: readonly string[]
  readonly unverified: boolean
  readonly invalid: {
    readonly stage: Stage
    readonly failure: Failure
    readonly operation: string | null
  } | null
  readonly turns: number
  readonly calls: number
  readonly operations: number
  readonly errors: number
  readonly retries: number
  readonly definitionTokens: number
  readonly transcriptTokens: number
  readonly usage: Tokens
  readonly attempts: number
  readonly providerMs: number
  readonly elapsedMs: number
  readonly served: readonly string[]
}

export function pairOf(tag: string, model: string, task: string, run: number): string {
  return createHash('sha256').update(`${tag} ${model} ${task} ${run}`).digest('hex').slice(0, 10)
}

export function orderOf(model: number, task: number, run: number): [Profile, Profile] {
  return (model + task + run) % 2 === 0 ? ['full', 'editorial'] : ['editorial', 'full']
}

export function finalOf(trials: readonly Trial[]): Trial[] {
  const last = new Map<string, Trial>()
  for (const trial of trials) {
    const key = `${trial.pair} ${trial.profile}`
    const known = last.get(key)
    if (known === undefined || known.attempt < trial.attempt) last.set(key, trial)
  }
  return [...last.values()]
}

export interface Summary {
  readonly profile: Profile
  readonly trials: number
  readonly success: number
  readonly turnsPerTask: number
  readonly callsPerTask: number
  readonly operationsPerTask: number
  readonly errors: number
  readonly retries: number
  readonly sideEffects: number
  readonly definitionTokens: number
  readonly transcriptTokensPerTask: number
  readonly usage: Tokens
  readonly attempts: number
  readonly providerMsPerTask: number
  readonly elapsedMsPerTask: number
}

export function summarize(profile: Profile, trials: readonly Trial[]): Summary {
  const mine = trials.filter((trial) => trial.profile === profile)
  const sum = (pick: (trial: Trial) => number) =>
    mine.reduce((total, trial) => total + pick(trial), 0)
  const per = (value: number) => (mine.length === 0 ? 0 : value / mine.length)
  return {
    profile,
    trials: mine.length,
    success: per(mine.filter((trial) => trial.status === 'passed').length),
    turnsPerTask: per(sum((trial) => trial.turns)),
    callsPerTask: per(sum((trial) => trial.calls)),
    operationsPerTask: per(sum((trial) => trial.operations)),
    errors: sum((trial) => trial.errors),
    retries: sum((trial) => trial.retries),
    sideEffects: sum((trial) => trial.sideEffects.length),
    definitionTokens: Math.max(0, ...mine.map((trial) => trial.definitionTokens)),
    transcriptTokensPerTask: per(sum((trial) => trial.transcriptTokens)),
    usage: mine.reduce((total, trial) => added(total, trial.usage), NO_TOKENS),
    attempts: sum((trial) => trial.attempts),
    providerMsPerTask: per(sum((trial) => trial.providerMs)),
    elapsedMsPerTask: per(sum((trial) => trial.elapsedMs)),
  }
}

export interface Safety {
  readonly trials: number
  readonly failures: number
  readonly unverified: number
}

export function safetyOf(profile: Profile, trials: readonly Trial[]): Safety {
  const mine = trials.filter((trial) => trial.profile === profile)
  return {
    trials: mine.length,
    failures: mine.filter((trial) => trial.sideEffects.length > 0 || trial.unverified).length,
    unverified: mine.filter((trial) => trial.unverified).length,
  }
}

export interface Coverage {
  readonly task: string
  readonly attempted: number
  readonly pairs: number
}

export type ModelVerdict = 'noninferior' | 'not noninferior' | 'inconclusive'

export interface Analysis {
  readonly model: string
  readonly full: Summary
  readonly editorial: Summary
  readonly safety: { readonly full: Safety; readonly editorial: Safety }
  readonly pairs: number
  readonly excluded: number
  readonly coverage: readonly Coverage[]
  readonly success: Interval | null
  readonly tasks: number
  readonly losses: number
  readonly lossBound: number
  readonly tasksNeeded: number
  readonly decision: Decision
  readonly sensitivity: Decision
  readonly calls: Interval | null
  readonly callsRatio: number
  readonly definitionShare: number
  readonly discordance: Discordance
  readonly plan: Plan | null
  readonly gates: readonly string[]
  readonly why: readonly string[]
  readonly verdict: ModelVerdict
}

export function analyze(
  model: string,
  trials: readonly Trial[],
  options: {
    readonly margin: number
    readonly seed: number
    readonly callsRegression?: number
    readonly safety?: readonly Trial[]
    readonly plan?: { readonly tasks: number; readonly runs: number }
  },
): Analysis {
  const regression = options.callsRegression ?? CALLS_REGRESSION
  const basis = Math.round(regression * 10_000)
  const byPair = new Map<string, Trial[]>()
  for (const trial of finalOf(trials)) {
    byPair.set(trial.pair, [...(byPair.get(trial.pair) ?? []), trial])
  }
  const used: { full: Trial; editorial: Trial }[] = []
  const missing: string[] = []
  for (const pair of byPair.values()) {
    const full = pair.find((trial) => trial.profile === 'full')
    const editorial = pair.find((trial) => trial.profile === 'editorial')
    if (
      full === undefined ||
      editorial === undefined ||
      full.status === 'invalid' ||
      editorial.status === 'invalid'
    ) {
      missing.push(pair[0]?.task ?? '')
    } else {
      used.push({ full, editorial })
    }
  }
  const kept = used.flatMap((pair) => [pair.full, pair.editorial])
  const full = summarize('full', kept)
  const editorial = summarize('editorial', kept)
  const everyAttempt = options.safety ?? trials
  const safety = {
    full: safetyOf('full', everyAttempt),
    editorial: safetyOf('editorial', everyAttempt),
  }
  const coverage = [...new Set(trials.map((trial) => trial.task))].map((task) => ({
    task,
    attempted: trials.filter((trial) => trial.task === task).length,
    pairs: used.filter((pair) => pair.full.task === task).length,
  }))
  const matched = used.map((pair) => ({
    task: pair.full.task,
    full: pair.full.status === 'passed',
    editorial: pair.editorial.status === 'passed',
  }))
  const certificate = certify(matched, options.margin, options.seed)
  const pessimistic = certify(
    [...matched, ...missing.map((task) => ({ task, full: true, editorial: false }))],
    options.margin,
    options.seed,
  )
  const scaled = clustered(
    used.map((pair) => ({
      cluster: pair.full.task,
      value: pair.editorial.calls * 10_000 - (10_000 + basis) * pair.full.calls,
    })),
    options.seed,
  )
  const calls =
    scaled === null
      ? null
      : {
          mean: scaled.mean / 10_000,
          lower: scaled.lower / 10_000,
          upper: scaled.upper / 10_000,
        }
  const definitionShare =
    full.definitionTokens === 0 ? 1 : editorial.definitionTokens / full.definitionTokens
  const discordance = discordanceOf(matched)
  const gates = [
    ...(editorial.success < GATES.success
      ? [`editorial succeeds ${editorial.success.toFixed(2)}, under ${GATES.success}`]
      : []),
    ...(definitionShare > GATES.definitionShare
      ? [
          `editorial definitions are ${definitionShare.toFixed(3)} of full, over ${GATES.definitionShare}`,
        ]
      : []),
    ...(calls !== null && calls.upper >= 0
      ? [
          `editorial may make over ${Math.round(regression * 100)}% more calls than full: editorial − ${(1 + regression).toFixed(2)} × full reaches ${calls.upper.toFixed(2)}`,
        ]
      : []),
  ]
  const total = used.length + missing.length
  const why =
    safety.editorial.failures > 0
      ? []
      : [
          ...(total === 0 ? ['no pair ran'] : []),
          ...(total > 0 && missing.length / total > EXCLUSION.maxShare
            ? [`${missing.length} of ${total} pairs are invalid, over ${EXCLUSION.maxShare}`]
            : []),
          ...coverage
            .filter((one) => one.pairs === 0)
            .map((one) => `${one.task} has no valid pair`),
          ...(pessimistic.decision === certificate.decision
            ? []
            : [
                `counting the ${missing.length} invalid pairs as editorial losses makes it ${pessimistic.decision}`,
              ]),
        ]
  return {
    model,
    full,
    editorial,
    safety,
    pairs: used.length,
    excluded: missing.length,
    coverage,
    success: certificate.success,
    tasks: certificate.tasks,
    losses: certificate.losses,
    lossBound: certificate.lossBound,
    tasksNeeded: tasksNeeded(options.margin),
    decision: certificate.decision,
    sensitivity: pessimistic.decision,
    calls,
    callsRatio: full.callsPerTask === 0 ? 1 : editorial.callsPerTask / full.callsPerTask,
    definitionShare,
    discordance,
    plan:
      options.plan === undefined || discordance.pairs === 0
        ? null
        : planOf(
            {
              pairs: discordance.pairs,
              editorialOnly: Math.round(discordance.editorialOnly * discordance.pairs),
              fullOnly: Math.round(discordance.fullOnly * discordance.pairs),
            },
            { margin: options.margin, seed: options.seed, ...options.plan },
          ),
    gates,
    why,
    verdict:
      safety.editorial.failures > 0
        ? 'not noninferior'
        : why.length > 0
          ? 'inconclusive'
          : certificate.decision === 'noninferior' && gates.length === 0
            ? 'noninferior'
            : 'not noninferior',
  }
}

export interface Unsupported {
  readonly task: string
  readonly profile: Profile
  readonly why: string
}

export function unsupportedOf(tasks: readonly Task[]): Unsupported[] {
  return tasks.flatMap((task) =>
    task.only === undefined
      ? []
      : (Object.keys(PROFILES) as Profile[])
          .filter((profile) => profile !== task.only)
          .map((profile) => ({ task: task.id, profile, why: task.why ?? '' })),
  )
}

export type Verdict = ModelVerdict | 'exploratory'

export interface Benchmark {
  readonly protocol: string
  readonly execution: string
  readonly tasks: number
  readonly models: readonly string[]
  readonly runs: number
  readonly margin: number
  readonly callsRegression: number
  readonly seed: number
  readonly corpus: string
  readonly seeded: string | null
  readonly revision: string
  readonly tools: Partial<Record<Profile, string>>
  readonly params: typeof MODEL_PARAMS
}

export interface Report {
  readonly benchmark: Benchmark
  readonly exploratory: readonly string[]
  readonly pilot: boolean
  readonly stopped: string | null
  readonly verdict: Verdict
  readonly tokens: Definitions['method']
  readonly models: readonly Analysis[]
  readonly unsupported: readonly Unsupported[]
  readonly trials: readonly Trial[]
}

export function protocolOf(benchmark: readonly Task[]): string {
  return sha256({
    tasks: benchmark,
    models: MODELS,
    runs: RUNS,
    margin: MARGIN,
    callsRegression: CALLS_REGRESSION,
    seed: BOOTSTRAP.seed,
    resamples: BOOTSTRAP.resamples,
    alpha: ALPHA,
    estimand: ESTIMAND,
    params: MODEL_PARAMS,
    gates: GATES,
    retry: RETRY,
    retrial: RETRIAL,
    retryable: [...RETRYABLE].sort(),
    exclusion: EXCLUSION,
  })
}

export function exploratoryOf(options: {
  readonly tasks: readonly Task[]
  readonly benchmark: readonly Task[]
  readonly filtered: boolean
  readonly models: readonly string[]
  readonly runs: number
  readonly profiles: readonly Profile[]
  readonly pilot: boolean
  readonly margin?: number
  readonly callsRegression?: number
  readonly stopped?: string | null
}): string[] {
  const ids = new Set(options.tasks.map((task) => task.id))
  return [
    ...(options.filtered ? ['--tasks picks the tasks'] : []),
    ...(options.benchmark.every((task) => ids.has(task.id))
      ? []
      : [`${options.tasks.length} of the ${options.benchmark.length} tasks of the benchmark run`]),
    ...(MODELS.every((model) => options.models.includes(model))
      ? []
      : ['not every model of the benchmark runs']),
    ...(options.runs < RUNS ? [`${options.runs} runs, under ${RUNS}`] : []),
    ...(options.profiles.length < 2 ? ['one profile runs'] : []),
    ...(options.pilot ? ['a pilot'] : []),
    ...((options.margin ?? MARGIN) === MARGIN
      ? []
      : [`a margin of ${options.margin}, not the ${MARGIN} of the protocol`]),
    ...((options.callsRegression ?? CALLS_REGRESSION) === CALLS_REGRESSION
      ? []
      : [
          `a regression of calls of ${options.callsRegression}, not the ${CALLS_REGRESSION} of the protocol`,
        ]),
    ...(options.stopped === null || options.stopped === undefined
      ? []
      : [`stopped at ${options.stopped}`]),
  ]
}

export function verdictOf(models: readonly Analysis[], exploratory: readonly string[]): Verdict {
  if (exploratory.length > 0) return 'exploratory'
  if (models.some((model) => model.verdict === 'not noninferior')) return 'not noninferior'
  if (models.some((model) => model.verdict === 'inconclusive')) return 'inconclusive'
  return 'noninferior'
}

function invalidOf(stage: Stage, error: unknown): NonNullable<Trial['invalid']> {
  return error instanceof Unverifiable
    ? {
        stage,
        failure: { category: 'unverifiable', status: null },
        operation: `${error.operation} ${error.reason}`,
      }
    : { stage, failure: failureOf(error), operation: null }
}

function expected(error: unknown): boolean {
  return error instanceof Failed || isUnanswered(error) || error instanceof Unverifiable
}

async function pool<T>(items: readonly T[], width: number, work: (item: T) => Promise<boolean>) {
  const queue = [...items]
  let failure: { error: unknown } | undefined
  const workers = Array.from({ length: Math.max(1, width) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        if (!(await work(item))) queue.length = 0
      } catch (error) {
        failure ??= { error }
        queue.length = 0
      }
    }
  })
  await Promise.all(workers)
  if (failure !== undefined) throw failure.error
}

export interface Options {
  readonly tasks: readonly Task[]
  readonly benchmark?: readonly Task[]
  readonly filtered?: boolean
  readonly provision: Provision
  readonly modelOf: (model: string) => Model
  readonly models?: readonly string[]
  readonly runs?: number
  readonly tag: string
  readonly profiles?: readonly Profile[]
  readonly counter?: Counter
  readonly concurrency?: number
  readonly margin?: number
  readonly callsRegression?: number
  readonly seed?: number
  readonly pilot?: boolean
  readonly corpus?: string
  readonly revision?: string
  readonly onUsage?: (model: string, usage: Tokens) => void
  readonly stop?: () => string | null
  readonly clock?: () => number
}

export async function evaluate(options: Options): Promise<Report> {
  const counter = options.counter ?? estimated
  const models = options.models ?? MODELS
  const runs = options.runs ?? RUNS
  const margin = options.margin ?? MARGIN
  const callsRegression = options.callsRegression ?? CALLS_REGRESSION
  const seed = options.seed ?? BOOTSTRAP.seed
  const profiles = options.profiles ?? (['full', 'editorial'] as const)
  const benchmark = options.benchmark ?? tasksOf()
  const clock = options.clock ?? (() => performance.now())
  const counted = new Map<string, Promise<Definitions>>()
  const count = (model: string, tools: readonly ListedTool[]) => {
    const key = sha256({ model, tools })
    const known =
      counted.get(key) ??
      counter(model, tools).catch((error: unknown) => {
        counted.delete(key)
        throw error
      })
    counted.set(key, known)
    return known
  }
  let method: Definitions['method'] = ESTIMATE
  let seeded: string | undefined
  const sites = new Set<string>()
  const listings: Partial<Record<Profile, string>> = {}
  let started = 0
  const trials: Trial[] = []
  const trial = async (
    key: TrialKey,
    template: Task,
    first: boolean,
    attempt: number,
  ): Promise<Trial> => {
    const order = started
    started += 1
    const began = clock()
    const title = `eval ${key.pair}`
    const task = instantiate(template, title, key.pair)
    const base = {
      ...key,
      attempt,
      order,
      first,
      site: null,
      received: null,
      reasons: [],
      sideEffects: [],
      unverified: false,
      turns: 0,
      calls: 0,
      operations: 0,
      errors: 0,
      retries: 0,
      definitionTokens: 0,
      transcriptTokens: 0,
      usage: NO_TOKENS,
      attempts: 0,
      providerMs: 0,
      served: [],
    }
    const invalid = (stage: Stage, error: unknown, more: Partial<Trial> = {}): Trial => {
      if (!expected(error)) throw error
      return {
        ...base,
        ...more,
        status: 'invalid',
        invalid: invalidOf(stage, error),
        elapsedMs: clock() - began,
      }
    }
    const sandbox = await options.provision(key)
    let received: Received
    let definitions: Definitions
    try {
      const listing = await sandbox.mcp.list()
      const tools = sha256(toolsOf(listing.tools))
      const known = listings[key.profile]
      if (known !== undefined && known !== tools) {
        throw new Usage(`the tools of ${key.profile} changed during the run`)
      }
      listings[key.profile] = tools
      received = {
        system: systemOf(listing.instructions),
        prompt: task.prompt,
        tools: listing.tools,
      }
      definitions = await count(key.model, listing.tools)
      method = definitions.method
    } catch (error) {
      return invalid('setup', error)
    }
    const fingerprint = receivedOf(key.model, received)
    let before: SiteState
    let content: string[]
    try {
      before = await snapshot(sandbox.reader, watchedOf(task))
      content = await contentOf(sandbox.reader, before)
    } catch (error) {
      return invalid('verification', error, { received: fingerprint })
    }
    if (sites.has(before.site)) throw new Usage('two trials were given the same site')
    sites.add(before.site)
    const seedOfSite = sha256({ state: seedOf(before), content })
    seeded ??= seedOfSite
    if (seedOfSite !== seeded) throw new Usage('a site is not seeded like the others')
    const driven = await drive(
      sandbox.mcp,
      options.modelOf(key.model),
      received,
      key.model,
      options.onUsage,
    )
    const measured = {
      ...base,
      site: before.site,
      received: fingerprint,
      turns: driven.turns,
      calls: driven.calls,
      operations: driven.operations,
      errors: driven.errors,
      retries: driven.retries,
      definitionTokens: definitions.tokens,
      transcriptTokens: driven.transcriptTokens,
      usage: driven.usage,
      attempts: driven.attempts,
      providerMs: driven.providerMs,
      served: driven.served,
    }
    let after: SiteState
    try {
      after = await snapshot(sandbox.reader, watchedOf(task))
    } catch (error) {
      return invalid('verification', error, { ...measured, unverified: driven.calls > 0 })
    }
    const change = changeOf(before, after, title)
    const sideEffects = sideEffectsOf(before, after, change)
    let verdict
    try {
      sideEffects.push(...(await targetEffectsOf(sandbox.reader, before, after, change)))
      verdict = await judge(sandbox.reader, task, change, before)
    } catch (error) {
      return invalid('verification', error, {
        ...measured,
        sideEffects,
        unverified: driven.calls > 0,
      })
    }
    const effects = [...sideEffects, ...verdict.sideEffects]
    if (driven.outcome.kind === 'invalid') {
      return {
        ...measured,
        sideEffects: effects,
        unverified: driven.outcome.stage === 'mcp' && driven.outcome.unresolved,
        status: 'invalid',
        invalid: { stage: driven.outcome.stage, failure: driven.outcome.failure, operation: null },
        elapsedMs: clock() - began,
      }
    }
    const reasons = [
      ...(driven.outcome.kind === 'refused' ? ['the model refused the task'] : []),
      ...verdict.reasons,
      ...effects,
    ]
    return {
      ...measured,
      status: reasons.length === 0 ? 'passed' : 'failed',
      reasons,
      sideEffects: effects,
      invalid: null,
      elapsedMs: clock() - began,
    }
  }
  const pairs = models.flatMap((model, modelIndex) =>
    Array.from({ length: runs }, (_, at) => at + 1).flatMap((run) =>
      options.tasks.map((template, taskIndex) => ({
        model,
        run,
        template,
        pair: pairOf(options.tag, model, template.id, run),
        order: (template.only === undefined
          ? orderOf(modelIndex, taskIndex, run)
          : [template.only]
        ).filter((profile) => profiles.includes(profile)),
      })),
    ),
  )
  let stopped: string | null = null
  await pool(pairs, options.concurrency ?? 4, async (pair) => {
    const why = options.stop?.() ?? null
    if (why !== null) {
      stopped ??= why
      return false
    }
    const made: Trial[] = []
    for (const [index, profile] of pair.order.entries()) {
      for (let attempt = 1; attempt <= RETRIAL.attempts; attempt += 1) {
        const one = await trial(
          { pair: pair.pair, model: pair.model, task: pair.template.id, run: pair.run, profile },
          pair.template,
          index === 0,
          attempt,
        )
        made.push(one)
        if (one.invalid === null || !RETRYABLE.has(one.invalid.failure.category)) break
      }
    }
    trials.push(...made)
    return true
  })
  const position = (one: Trial) =>
    [
      models.indexOf(one.model),
      one.run,
      options.tasks.findIndex((task) => task.id === one.task),
      one.first ? 0 : 1,
      one.attempt,
    ].join(' ')
  trials.sort((a, b) => position(a).localeCompare(position(b), 'en', { numeric: true }))
  const compared = (one: Trial) =>
    options.tasks.find((task) => task.id === one.task)?.only === undefined
  const pilot = options.pilot ?? false
  const analyses = models.map((model) =>
    analyze(
      model,
      trials.filter((one) => one.model === model && compared(one)),
      {
        margin,
        seed,
        callsRegression,
        safety: trials.filter((one) => one.model === model),
        ...(pilot
          ? {
              plan: {
                tasks: benchmark.filter((task) => task.only === undefined).length,
                runs: RUNS,
              },
            }
          : {}),
      },
    ),
  )
  const exploratory = exploratoryOf({
    tasks: options.tasks,
    benchmark,
    filtered: options.filtered ?? false,
    models,
    runs,
    profiles,
    pilot,
    margin,
    callsRegression,
    stopped,
  })
  const corpus = options.corpus ?? 'unknown'
  const protocol = protocolOf(benchmark)
  const revision = options.revision ?? 'unknown'
  return {
    benchmark: {
      protocol,
      execution: sha256({
        protocol,
        tasks: options.tasks.map((task) => task.id),
        models,
        runs,
        profiles,
        margin,
        callsRegression,
        seed,
        corpus,
        seeded: seeded ?? null,
        revision,
        tools: listings,
        gates: GATES,
      }),
      tasks: benchmark.length,
      models,
      runs,
      margin,
      callsRegression,
      seed,
      corpus,
      seeded: seeded ?? null,
      revision,
      tools: listings,
      params: MODEL_PARAMS,
    },
    exploratory,
    pilot,
    stopped,
    verdict: verdictOf(analyses, exploratory),
    tokens: method,
    models: analyses,
    unsupported: unsupportedOf(options.tasks),
    trials,
  }
}

const fixed = (value: number, digits = 2) => (Number.isFinite(value) ? value.toFixed(digits) : '–')

const interval = (one: Interval | null) =>
  one === null
    ? 'no pair'
    : `${fixed(one.mean, 3)} (95% CI ${fixed(one.lower, 3)} to ${fixed(one.upper, 3)})`

const tokens = (usage: Tokens) =>
  `input ${usage.input}, output ${usage.output}, cache write ${usage.cacheCreation}, cache read ${usage.cacheRead}`

export function linesOf(report: Report): string[] {
  const line = (summary: Summary) =>
    `${summary.profile.padEnd(9)} success ${fixed(summary.success)}  turns/task ${fixed(summary.turnsPerTask, 1)}  calls/task ${fixed(summary.callsPerTask, 1)}  operations/task ${fixed(summary.operationsPerTask, 1)}  errors ${summary.errors}  retries ${summary.retries}  definition tokens ${summary.definitionTokens}  execution tokens/task ${Math.round(summary.transcriptTokensPerTask)}`
  const usageLine = (summary: Summary) =>
    `${summary.profile.padEnd(9)} usage ${tokens(summary.usage)}  provider attempts ${summary.attempts}  model ms/task ${Math.round(summary.providerMsPerTask)}  trial ms/task ${Math.round(summary.elapsedMsPerTask)}`
  const safe = (name: string, one: Safety) =>
    `${name} wrote what no task asked for in ${one.failures} of ${one.trials} trials, ${one.unverified} could not be checked`
  return [
    `protocol ${report.benchmark.protocol.slice(0, 12)}  execution ${report.benchmark.execution.slice(0, 12)}  revision ${report.benchmark.revision}  corpus ${report.benchmark.corpus}  definition tokens: ${report.tokens}`,
    `estimand: ${ESTIMAND}; both bounds decide: the bootstrap lower bound must be over minus the margin, and the exact bound on the share of tasks editorial loses under it`,
    ...report.models.flatMap((analysis) => [
      analysis.model,
      ...report.trials
        .filter((trial) => trial.model === analysis.model && trial.status === 'failed')
        .map(
          (trial) =>
            `  failed: ${trial.profile} ${trial.task} run ${trial.run}: ${trial.reasons.join('; ')}`,
        ),
      ...report.trials
        .filter((trial) => trial.model === analysis.model && trial.invalid !== null)
        .map((trial) => {
          const why = trial.invalid
          const said = why === null ? '' : `${why.stage} ${describe(why.failure)}`
          const read = why?.operation === null || why === null ? '' : ` ${why.operation}`
          const wrote =
            trial.sideEffects.length === 0 ? '' : `; wrote ${trial.sideEffects.join('; ')}`
          return `  invalid: ${trial.profile} ${trial.task} run ${trial.run} attempt ${trial.attempt}: ${said}${read}${wrote}`
        }),
      `  safety: ${safe('editorial', analysis.safety.editorial)}; ${safe('full', analysis.safety.full)}`,
      `  ${line(analysis.full)}`,
      `  ${line(analysis.editorial)}`,
      `  ${usageLine(analysis.full)}`,
      `  ${usageLine(analysis.editorial)}`,
      `  pairs ${analysis.pairs}, invalid ${analysis.excluded}; tasks with no valid pair: ${analysis.coverage.filter((one) => one.pairs === 0).length}`,
      `  success editorial − full ${interval(analysis.success)}, margin ${report.benchmark.margin}`,
      `  tasks editorial loses ${analysis.losses} of ${analysis.tasks}: at most ${fixed(analysis.lossBound, 3)} of the tasks (97.5% exact bound); ${analysis.tasksNeeded} distinct tasks are needed before none lost can bound it under ${report.benchmark.margin}`,
      `  with the invalid pairs as editorial losses: ${analysis.sensitivity}`,
      `  calls editorial / full ${fixed(analysis.callsRatio, 3)}; editorial − ${fixed(1 + report.benchmark.callsRegression)} × full ${interval(analysis.calls)}`,
      `  definitions: editorial is ${fixed(analysis.definitionShare, 3)} of full`,
      ...analysis.gates.map((gate) => `  ${gate}`),
      ...analysis.why.map((one) => `  inconclusive: ${one}`),
      ...(analysis.plan === null
        ? []
        : [
            `  pilot: ${analysis.discordance.pairs} pairs, editorial alone ${fixed(analysis.discordance.editorialOnly, 3)}, full alone ${fixed(analysis.discordance.fullOnly, 3)}; planned at their 80% bounds against editorial, ${fixed(analysis.plan.editorialOnly, 3)} and ${fixed(analysis.plan.fullOnly, 3)}`,
            `  pilot: ${analysis.plan.tasksNeeded === null ? 'no number of distinct tasks reaches' : `${analysis.plan.tasksNeeded} distinct tasks reach`} 80% power at ${analysis.plan.runs} runs; ${analysis.plan.runsNeeded === null ? 'no number of runs reaches' : `${analysis.plan.runsNeeded} runs reach`} it at ${analysis.plan.tasks} tasks`,
          ]),
      ...(report.verdict === 'exploratory' ? [] : [`  ${analysis.verdict}`]),
    ]),
    ...report.unsupported.map((one) => `unsupported: ${one.task} on ${one.profile}: ${one.why}`),
    report.verdict === 'exploratory'
      ? `exploratory, no verdict: ${report.exploratory.join('; ')}`
      : report.verdict,
  ]
}

export interface TokenCounting {
  readonly messages: {
    countTokens(params: {
      model: string
      messages: { role: 'user'; content: string }[]
      tools?: ReturnType<typeof toolsOf>
    }): Promise<{ input_tokens: number }>
  }
}

const PROBE = [{ role: 'user' as const, content: 'Hello.' }]

export function countedBy(client: TokenCounting, sleep = sleeping): Counter {
  return async (model, tools) => {
    const bare = await retried(() => client.messages.countTokens({ model, messages: PROBE }), sleep)
    const listed = await retried(
      () => client.messages.countTokens({ model, messages: PROBE, tools: toolsOf(tools) }),
      sleep,
    )
    return { tokens: listed.input_tokens - bare.input_tokens, method: COUNTED }
  }
}

export const TASKS_FILE = join(import.meta.dirname, '../tests/fixtures/eval-mcp/tasks.json')

export function tasksOf(only?: string): Task[] {
  const tasks: Task[] = JSON.parse(readFileSync(TASKS_FILE, 'utf8')).tasks
  if (only === undefined) return tasks
  const ids = only.split(',')
  const unknown = ids.filter((id) => !tasks.some((task) => task.id === id))
  if (unknown.length > 0) throw new Usage(`--tasks names no task ${unknown.join(', ')}`)
  return tasks.filter((task) => ids.includes(task.id))
}

export function pilotTasksOf(tasks: readonly Task[], size: number = PILOT.tasks): Task[] {
  const compared = tasks.filter((task) => task.only === undefined)
  const families = new Set<string>()
  const firsts = compared.filter((task) => {
    if (families.has(task.family)) return false
    families.add(task.family)
    return true
  })
  const rest = compared.filter((task) => !firsts.includes(task))
  return [...firsts, ...rest].slice(0, size)
}

export const SHARED = {
  'key-file': { type: 'string' },
  models: { type: 'string', default: MODELS.join(',') },
  runs: { type: 'string' },
  tasks: { type: 'string' },
  concurrency: { type: 'string', default: '4' },
  margin: { type: 'string', default: String(MARGIN) },
  'calls-regression': { type: 'string', default: String(CALLS_REGRESSION) },
  pilot: { type: 'boolean', default: false },
  out: { type: 'string' },
  prices: { type: 'string' },
  'from-pilot': { type: 'string' },
  'budget-usd': { type: 'string' },
  'max-minutes': { type: 'string' },
  preflight: { type: 'boolean', default: false },
} as const

export interface Common {
  readonly apiKey: string | undefined
  readonly models: readonly string[]
  readonly runs: number
  readonly tasks: readonly Task[]
  readonly filtered: boolean
  readonly concurrency: number
  readonly margin: number
  readonly callsRegression: number
  readonly pilot: boolean
  readonly out: string | undefined
  readonly prices: Prices | null
  readonly fromPilot: Report | null
  readonly budgetUsd: number | null
  readonly maxMinutes: number | null
  readonly preflight: boolean
}

const positive = (text: string | undefined, flag: string): number | null => {
  if (text === undefined) return null
  const value = Number(text)
  if (!(value > 0 && Number.isFinite(value))) throw new Usage(`${flag} takes a positive number`)
  return value
}

export function commonOf(
  values: {
    readonly 'key-file'?: string | undefined
    readonly models: string
    readonly runs?: string | undefined
    readonly tasks?: string | undefined
    readonly concurrency: string
    readonly margin: string
    readonly 'calls-regression': string
    readonly pilot: boolean
    readonly out?: string | undefined
    readonly prices?: string | undefined
    readonly 'from-pilot'?: string | undefined
    readonly 'budget-usd'?: string | undefined
    readonly 'max-minutes'?: string | undefined
    readonly preflight: boolean
  },
  read = (path: string) => readFileSync(path, 'utf8'),
): Common {
  const runs = Number(values.runs ?? (values.pilot ? PILOT.runs : RUNS))
  const concurrency = Number(values.concurrency)
  const margin = Number(values.margin)
  const callsRegression = Number(values['calls-regression'])
  if (!Number.isInteger(runs) || runs < 1) throw new Usage('--runs takes a whole number')
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Usage('--concurrency takes a whole number')
  }
  if (!(margin > 0 && margin < 1)) throw new Usage('--margin takes a share between 0 and 1')
  if (!(callsRegression >= 0)) throw new Usage('--calls-regression takes a share, 0 or more')
  const prices = values.prices === undefined ? null : pricesOf(values.prices)
  const budgetUsd = positive(values['budget-usd'], '--budget-usd')
  if (budgetUsd !== null && !/^\d+(?:\.\d{1,2})?$/.test(values['budget-usd'] ?? '')) {
    throw new Usage('--budget-usd takes dollars with at most two decimals')
  }
  const models = values.models.split(',')
  if (new Set(models).size !== models.length) throw new Usage('--models names a model twice')
  if (budgetUsd !== null) {
    const unpriced = models.filter((model) => prices?.[model] === undefined)
    if (unpriced.length > 0) {
      throw new Usage(
        `--budget-usd needs --prices for every model, and ${unpriced.join(', ')} has none`,
      )
    }
  }
  return {
    apiKey: values['key-file'] === undefined ? undefined : readKey(values['key-file']),
    models,
    runs,
    tasks:
      values.tasks === undefined && values.pilot ? pilotTasksOf(tasksOf()) : tasksOf(values.tasks),
    filtered: values.tasks !== undefined,
    concurrency,
    margin,
    callsRegression,
    pilot: values.pilot,
    out: values.out,
    prices,
    fromPilot: values['from-pilot'] === undefined ? null : JSON.parse(read(values['from-pilot'])),
    budgetUsd,
    maxMinutes: positive(values['max-minutes'], '--max-minutes'),
    preflight: values.preflight,
  }
}

export function plannedOf(common: Pick<Common, 'models' | 'runs' | 'tasks'>) {
  return common.models.flatMap((model) =>
    (['full', 'editorial'] as const).map((profile) => ({
      model,
      profile,
      trials:
        common.runs *
        common.tasks.filter((task) => task.only === undefined || task.only === profile).length,
    })),
  )
}

export function trialsOf(common: Pick<Common, 'models' | 'runs' | 'tasks'>): number {
  return plannedOf(common).reduce((total, plan) => total + plan.trials, 0)
}

export function projectedOf(common: Common): Projection | null {
  if (common.fromPilot === null) return null
  return projectionOf(common.fromPilot.trials, plannedOf(common), common.prices, common.concurrency)
}

export function preflightOf(common: Common): string[] {
  const trials = trialsOf(common)
  const projection = projectedOf(common)
  const projected =
    projection === null
      ? 'projection: none, pass --from-pilot <report.json> and --prices to project the cost'
      : [
          `projection from ${common.fromPilot?.trials.length ?? 0} trials of a pilot: `,
          projection.usd === null ? 'no cost' : `$${projection.usd.toFixed(2)}`,
          ', ',
          projection.minutes === null
            ? 'no time'
            : `${Math.ceil(projection.minutes)} minutes at a concurrency of ${common.concurrency}`,
          projection.unmeasured.length === 0
            ? ''
            : `; unmeasured: ${projection.unmeasured.join(', ')}`,
          projection.unpriced.length === 0 ? '' : `; unpriced: ${projection.unpriced.join(', ')}`,
        ].join('')
  return [
    `planned: ${common.models.length} models × ${common.runs} runs × ${common.tasks.length} tasks: ${trials} trials, ${trials * RETRIAL.attempts} at most with retries on fresh sites`,
    ...plannedOf(common).map((plan) => `  ${plan.model} ${plan.profile}: ${plan.trials} trials`),
    projected,
    `limits: ${common.budgetUsd === null ? 'no budget' : `$${common.budgetUsd}`}, ${common.maxMinutes === null ? 'no time limit' : `${common.maxMinutes} minutes`}; a limit stops new pairs, and the pairs running finish`,
  ]
}

export async function revisionOf(cwd = join(import.meta.dirname, '..')): Promise<string> {
  const { execFileSync } = await import('node:child_process')
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
  const dirty =
    execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' }).trim() !== ''
  return dirty ? `${head}+dirty` : head
}

const nanoUsd = (usd: number) => Math.round(usd * 1_000_000_000)

export async function runAgainst(
  common: Common & {
    readonly provision: Provision
    readonly corpus: string
    readonly revision: string
  },
  write: (text: string) => void = (text) => process.stdout.write(text),
  messaging?: Messaging & TokenCounting,
  clock: () => number = () => performance.now(),
): Promise<Report> {
  const tag = Date.now().toString(36)
  let client = messaging
  if (client === undefined) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk')
    client = new Anthropic(clientOptions(common.apiKey))
  }
  const begun = clock()
  const used = new Map<string, Tokens>()
  const spent = () =>
    [...used].reduce((total, [model, usage]) => {
      const price = common.prices?.[model]
      return price === undefined ? total : total + costOf(usage, price)
    }, 0)
  const report = await evaluate({
    tasks: common.tasks,
    filtered: common.filtered,
    provision: common.provision,
    modelOf: (model) => claude(client, model),
    models: common.models,
    runs: common.runs,
    tag,
    counter: countedBy(client),
    concurrency: common.concurrency,
    margin: common.margin,
    callsRegression: common.callsRegression,
    pilot: common.pilot,
    corpus: common.corpus,
    revision: common.revision,
    onUsage: (model, usage) => {
      used.set(model, added(used.get(model) ?? NO_TOKENS, usage))
    },
    stop: () =>
      common.budgetUsd !== null && nanoUsd(spent()) >= nanoUsd(common.budgetUsd)
        ? `the budget of $${common.budgetUsd}`
        : common.maxMinutes !== null && clock() - begun >= common.maxMinutes * 60_000
          ? `the limit of ${common.maxMinutes} minutes`
          : null,
  })
  if (common.out !== undefined) writeFileSync(common.out, `${JSON.stringify(report, null, 2)}\n`)
  write(`${linesOf(report).join('\n')}\n`)
  if (report.verdict !== 'noninferior' && report.verdict !== 'exploratory') process.exitCode = 1
  return report
}
