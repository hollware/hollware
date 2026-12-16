export interface Interval {
  readonly mean: number
  readonly lower: number
  readonly upper: number
}

export interface Clustered {
  readonly cluster: string
  readonly value: number
}

export const BOOTSTRAP = { resamples: 2000, seed: 20261216, level: 0.95 } as const

export const ALPHA = 0.025

export const ESTIMAND =
  'the success of editorial minus that of full, averaged over the tasks of this fixed benchmark of common editorial workflows, each task weighed by its matched pairs'

export function generator(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

interface Groups {
  readonly sums: Float64Array
  readonly counts: Float64Array
  readonly mean: number
}

function groupsOf(values: readonly Clustered[]): Groups {
  const groups = new Map<string, { sum: number; count: number }>()
  for (const { cluster, value } of values) {
    const group = groups.get(cluster) ?? { sum: 0, count: 0 }
    groups.set(cluster, { sum: group.sum + value, count: group.count + 1 })
  }
  const names = [...groups.keys()].sort()
  return {
    sums: Float64Array.from(names, (name) => groups.get(name)?.sum ?? 0),
    counts: Float64Array.from(names, (name) => groups.get(name)?.count ?? 0),
    mean: values.reduce((total, one) => total + one.value, 0) / values.length,
  }
}

export function clustered(
  values: readonly Clustered[],
  seed: number = BOOTSTRAP.seed,
  resamples: number = BOOTSTRAP.resamples,
): Interval | null {
  if (values.length === 0) return null
  const { sums, counts, mean } = groupsOf(values)
  const next = generator(seed)
  const means = new Float64Array(resamples)
  for (let resample = 0; resample < resamples; resample += 1) {
    let sum = 0
    let count = 0
    for (let draw = 0; draw < sums.length; draw += 1) {
      const at = Math.floor(next() * sums.length)
      sum += sums[at] ?? 0
      count += counts[at] ?? 0
    }
    means[resample] = sum / count
  }
  means.sort()
  const tail = (1 - BOOTSTRAP.level) / 2
  return {
    mean,
    lower: means[Math.floor(tail * resamples)] ?? Number.NaN,
    upper: means[Math.ceil((1 - tail) * resamples) - 1] ?? Number.NaN,
  }
}

export function binomialCdf(k: number, n: number, p: number): number {
  if (k < 0) return 0
  if (k >= n || p <= 0) return 1
  if (p >= 1) return 0
  const odds = Math.log(p) - Math.log1p(-p)
  let log = n * Math.log1p(-p)
  let total = Math.exp(log)
  for (let at = 1; at <= k; at += 1) {
    log += Math.log((n - at + 1) / at) + odds
    total += Math.exp(log)
  }
  return Math.min(1, total)
}

export function upperBound(losses: number, tasks: number, alpha: number = ALPHA): number {
  if (tasks === 0 || losses >= tasks) return 1
  let low = 0
  let high = 1
  for (let step = 0; step < 100; step += 1) {
    const middle = (low + high) / 2
    if (binomialCdf(losses, tasks, middle) > alpha) low = middle
    else high = middle
  }
  return high
}

export function tasksNeeded(margin: number, alpha: number = ALPHA): number {
  return Math.floor(Math.log(alpha) / Math.log(1 - margin)) + 1
}

export interface Matched {
  readonly task: string
  readonly full: boolean
  readonly editorial: boolean
}

export function lossesOf(pairs: readonly Matched[]): { tasks: number; losses: number } {
  const net = new Map<string, number>()
  for (const pair of pairs) {
    net.set(pair.task, (net.get(pair.task) ?? 0) + Number(pair.editorial) - Number(pair.full))
  }
  return { tasks: net.size, losses: [...net.values()].filter((value) => value < 0).length }
}

export type Decision = 'noninferior' | 'not noninferior' | 'inconclusive'

export interface Certificate {
  readonly success: Interval | null
  readonly tasks: number
  readonly losses: number
  readonly lossBound: number
  readonly decision: Decision
}

export function certify(
  pairs: readonly Matched[],
  margin: number,
  seed: number = BOOTSTRAP.seed,
  resamples: number = BOOTSTRAP.resamples,
): Certificate {
  const { tasks, losses } = lossesOf(pairs)
  const lossBound = upperBound(losses, tasks)
  const success = clustered(
    pairs.map((pair) => ({
      cluster: pair.task,
      value: Number(pair.editorial) - Number(pair.full),
    })),
    seed,
    resamples,
  )
  const decision: Decision =
    success === null
      ? 'inconclusive'
      : lossBound < margin && success.lower > -margin
        ? 'noninferior'
        : 'not noninferior'
  return { success, tasks, losses, lossBound, decision }
}

export function certifies(
  pairs: readonly Matched[],
  margin: number,
  seed: number = BOOTSTRAP.seed,
  resamples: number = BOOTSTRAP.resamples,
): boolean {
  const { tasks, losses } = lossesOf(pairs)
  if (tasks === 0 || losses >= margin * tasks) return false
  return certify(pairs, margin, seed, resamples).decision === 'noninferior'
}

export interface Discordance {
  readonly pairs: number
  readonly editorialOnly: number
  readonly fullOnly: number
}

export function discordanceOf(
  pairs: readonly { readonly full: boolean; readonly editorial: boolean }[],
): Discordance {
  return {
    pairs: pairs.length,
    editorialOnly: pairs.filter((pair) => pair.editorial && !pair.full).length / pairs.length,
    fullOnly: pairs.filter((pair) => pair.full && !pair.editorial).length / pairs.length,
  }
}

export type Draw = (task: number, run: number, next: () => number) => Omit<Matched, 'task'>

export function simulated(tasks: number, runs: number, draw: Draw, next: () => number): Matched[] {
  const pairs: Matched[] = []
  for (let task = 0; task < tasks; task += 1) {
    for (let run = 0; run < runs; run += 1)
      pairs.push({ task: `t${task}`, ...draw(task, run, next) })
  }
  return pairs
}

export interface Simulation {
  readonly tasks: number
  readonly runs: number
  readonly margin: number
  readonly sims: number
  readonly seed: number
  readonly resamples?: number
  readonly setup?: (next: () => number) => Draw
  readonly draw?: Draw
}

export function certificationRate(simulation: Simulation): number {
  const next = generator(simulation.seed)
  let certified = 0
  for (let sim = 0; sim < simulation.sims; sim += 1) {
    const draw = simulation.setup?.(next) ?? simulation.draw
    if (draw === undefined) return 0
    const pairs = simulated(simulation.tasks, simulation.runs, draw, next)
    if (certifies(pairs, simulation.margin, simulation.seed + sim, simulation.resamples)) {
      certified += 1
    }
  }
  return certified / simulation.sims
}

export const POWER = {
  target: 0.8,
  sims: 200,
  resamples: 500,
  maxTasks: 2000,
  maxRuns: 10,
  level: 0.8,
} as const

export function lowerBound(successes: number, trials: number, alpha: number): number {
  return successes === 0 ? 0 : 1 - upperBound(trials - successes, trials, alpha)
}

export interface Pilot {
  readonly pairs: number
  readonly editorialOnly: number
  readonly fullOnly: number
}

export function conservativeOf(pilot: Pilot): { editorialOnly: number; fullOnly: number } {
  const tail = (1 - POWER.level) / 2
  return {
    editorialOnly: lowerBound(pilot.editorialOnly, pilot.pairs, tail),
    fullOnly: upperBound(pilot.fullOnly, pilot.pairs, tail),
  }
}

export interface Plan {
  readonly tasks: number
  readonly runs: number
  readonly editorialOnly: number
  readonly fullOnly: number
  readonly tasksNeeded: number | null
  readonly runsNeeded: number | null
}

export function planOf(
  pilot: Pilot,
  options: {
    readonly margin: number
    readonly tasks: number
    readonly runs: number
    readonly seed: number
    readonly sims?: number
    readonly resamples?: number
  },
): Plan {
  const rates = conservativeOf(pilot)
  const draw: Draw = (_task, _run, next) => {
    const roll = next()
    if (roll < rates.fullOnly) return { full: true, editorial: false }
    if (roll < rates.fullOnly + rates.editorialOnly) return { full: false, editorial: true }
    return { full: true, editorial: true }
  }
  const powered = (tasks: number, runs: number) =>
    certificationRate({
      tasks,
      runs,
      margin: options.margin,
      sims: options.sims ?? POWER.sims,
      seed: options.seed,
      resamples: options.resamples ?? POWER.resamples,
      draw,
    }) >= POWER.target
  const least = (from: number, to: number, enough: (value: number) => boolean) => {
    if (!enough(to)) return null
    let low = from
    let high = to
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (enough(middle)) high = middle
      else low = middle + 1
    }
    return low
  }
  let runsNeeded: number | null = null
  for (let runs = 1; runs <= POWER.maxRuns && runsNeeded === null; runs += 1) {
    if (powered(options.tasks, runs)) runsNeeded = runs
  }
  return {
    tasks: options.tasks,
    runs: options.runs,
    ...rates,
    tasksNeeded: least(tasksNeeded(options.margin), POWER.maxTasks, (tasks) =>
      powered(tasks, options.runs),
    ),
    runsNeeded,
  }
}
