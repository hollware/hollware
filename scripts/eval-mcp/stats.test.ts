import { describe, expect, it } from 'vite-plus/test'

import {
  ALPHA,
  binomialCdf,
  certificationRate,
  certify,
  clustered,
  conservativeOf,
  discordanceOf,
  generator,
  lossesOf,
  planOf,
  tasksNeeded,
  upperBound,
  type Draw,
  type Matched,
} from './stats.ts'

const agreeing = (tasks: number, runs = 1): Matched[] =>
  Array.from({ length: tasks * runs }, (_, at) => ({
    task: `t${Math.floor(at / runs)}`,
    full: true,
    editorial: true,
  }))

describe('the statistics of the evaluation', () => {
  it('draws the same numbers from the same seed', () => {
    const first = generator(7)
    const again = generator(7)
    const draws = [first(), first(), first()]

    expect([again(), again(), again()]).toEqual(draws)
    expect(draws.every((draw) => draw >= 0 && draw < 1)).toBe(true)
    expect(generator(8)()).not.toBe(draws[0])
  })

  it('bounds a paired difference by resampling whole tasks, at the 2.5th and 97.5th percentiles', () => {
    expect(
      clustered([
        { cluster: 'a', value: -1 },
        { cluster: 'a', value: -1 },
        { cluster: 'b', value: 0 },
        { cluster: 'b', value: 0 },
      ]),
    ).toEqual({ mean: -0.5, lower: -1, upper: 0 })
    expect(
      clustered(
        Array.from({ length: 10 }, (_, task) => ({
          cluster: `t${task}`,
          value: task === 0 ? -1 : 0,
        })),
      ),
    ).toEqual({ mean: -0.1, lower: -0.3, upper: 0 })
    expect(clustered([])).toBeNull()
  })

  it('weighs a task by its pairs: a task of three pairs moves the mean more than one of one', () => {
    expect(
      clustered([
        { cluster: 'a', value: 1 },
        { cluster: 'a', value: 1 },
        { cluster: 'a', value: 1 },
        { cluster: 'b', value: 0 },
      ])?.mean,
    ).toBe(0.75)
  })

  it('sums the binomial distribution and bounds a share of losses from above, exactly', () => {
    expect(binomialCdf(0, 40, 0.05)).toBeCloseTo(0.128512, 6)
    expect(binomialCdf(1, 80, 0.05)).toBeCloseTo(0.086054, 6)
    expect(upperBound(0, 40)).toBeCloseTo(0.088097, 6)
    expect(upperBound(1, 40)).toBeCloseTo(0.131586, 6)
    expect(upperBound(0, 80)).toBeCloseTo(0.045064, 6)
    expect(upperBound(2, 100)).toBeCloseTo(0.070384, 6)
    expect([upperBound(0, 0), upperBound(3, 3)]).toEqual([1, 1])
  })

  it('needs 72 distinct tasks before no loss at all can bound the share of losses under 5%', () => {
    expect([tasksNeeded(0.05), tasksNeeded(0.1)]).toEqual([72, 36])
  })

  it('counts a task as a loss when editorial passes fewer of its runs than full', () => {
    expect(
      lossesOf([
        { task: 'a', full: true, editorial: false },
        { task: 'a', full: false, editorial: true },
        { task: 'b', full: true, editorial: false },
        { task: 'b', full: true, editorial: true },
        { task: 'c', full: false, editorial: true },
      ]),
    ).toEqual({ tasks: 3, losses: 1 })
  })

  it('certifies no parity from 40 tasks that all agree: no loss of 40 bounds the share at 8.8%', () => {
    const forty = certify(agreeing(40, 3), 0.05)
    expect([forty.success, forty.losses, forty.decision]).toEqual([
      { mean: 0, lower: 0, upper: 0 },
      0,
      'not noninferior',
    ])
    expect(forty.lossBound).toBeCloseTo(0.088097, 6)
    expect(certify(agreeing(80), 0.05).decision).toBe('noninferior')
    expect(certify([], 0.05).decision).toBe('inconclusive')
  })

  it('needs the bootstrap too: one loss of 200 tasks bounds the share at 2.7%, but its 40 pairs sink the mean', () => {
    const heavy = [
      ...agreeing(199),
      ...Array.from({ length: 40 }, () => ({ task: 'heavy', full: true, editorial: false })),
    ]
    const certificate = certify(heavy, 0.05)
    expect([certificate.tasks, certificate.losses, certificate.decision]).toEqual([
      200,
      1,
      'not noninferior',
    ])
    expect(certificate.lossBound).toBeCloseTo(0.027542, 6)
    expect(certificate.success?.lower).toBeLessThan(-0.05)
  })
})

describe('the false certifications of the rule, simulated at the margin', () => {
  const margin = 0.05
  const base = { tasks: 80, runs: 3, margin, sims: 2000, seed: 11, resamples: 200 }

  it('certifies a benchmark whose sparse tasks editorial always fails no more than 2.5% of the time', () => {
    const sparse = (next: () => number): Draw => {
      const broken = Array.from({ length: 80 }, () => next() < margin)
      return (task) => ({ full: true, editorial: broken[task] !== true })
    }
    expect(certificationRate({ ...base, setup: sparse })).toBeLessThanOrEqual(ALPHA)
  })

  it('certifies tasks whose two profiles fail together, editorial 5 points lower on each, no more than 2.5%', () => {
    const correlated = (next: () => number): Draw => {
      const easy = Array.from({ length: 80 }, () => 0.5 + 0.5 * next())
      return (task, _run, roll) => {
        const pass = easy[task] ?? 1
        const full = roll() < pass
        return { full, editorial: full && roll() >= margin / pass }
      }
    }
    expect(certificationRate({ ...base, runs: 1, setup: correlated })).toBeLessThanOrEqual(ALPHA)
  })

  it('certifies heterogeneous tasks, a tenth much worse and a fifth better, no more than 2.5%', () => {
    const mixed = (next: () => number): Draw => {
      const kinds = Array.from({ length: 80 }, () => next())
      return (task, _run, roll) => {
        const kind = kinds[task] ?? 1
        if (kind < 0.1) return { full: true, editorial: roll() >= 0.9 }
        if (kind < 0.3) return { full: roll() >= 0.2, editorial: true }
        return { full: true, editorial: true }
      }
    }
    expect(certificationRate({ ...base, setup: mixed })).toBeLessThanOrEqual(ALPHA)
  })

  it('certifies a benchmark of 80 tasks where both profiles always agree, every time', () => {
    expect(
      certificationRate({
        ...base,
        sims: 50,
        draw: () => ({ full: true, editorial: true }),
      }),
    ).toBe(1)
  })
})

describe('the plan a pilot gives', () => {
  it('estimates the discordance of a pilot', () => {
    expect(
      discordanceOf([
        { full: true, editorial: true },
        { full: true, editorial: false },
        { full: false, editorial: true },
        { full: false, editorial: false },
      ]),
    ).toEqual({ pairs: 4, editorialOnly: 0.25, fullOnly: 0.25 })
  })

  it('plans with the 80% bound of the pilot against editorial: no loss of 10 pairs could still be 20.6%', () => {
    const rates = conservativeOf({ pairs: 10, editorialOnly: 0, fullOnly: 0 })
    expect(rates.editorialOnly).toBe(0)
    expect(rates.fullOnly).toBeCloseTo(0.205672, 6)
  })

  it('finds no number of tasks or runs for a pilot of ten pairs, and the tasks a large clean pilot needs', () => {
    expect(
      planOf(
        { pairs: 10, editorialOnly: 0, fullOnly: 0 },
        { margin: 0.05, tasks: 40, runs: 3, seed: 3, sims: 40, resamples: 100 },
      ),
    ).toMatchObject({ tasksNeeded: null, runsNeeded: null })
    const clean = planOf(
      { pairs: 3000, editorialOnly: 0, fullOnly: 0 },
      { margin: 0.05, tasks: 40, runs: 1, seed: 3, sims: 40, resamples: 100 },
    )
    expect([clean.runsNeeded, clean.tasksNeeded]).toEqual([null, 72])
  })
})
