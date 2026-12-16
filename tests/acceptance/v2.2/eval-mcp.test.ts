import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  evaluate,
  instantiate,
  judge,
  mcpOver,
  PROFILES,
  summarize,
  type Conversation,
  type Model,
  type Profile,
  type Task,
  type ToolCall,
} from '../../../scripts/eval-mcp.ts'
import { createPlaygroundHarness, HOLLWARE_URL, seedOwnerToken } from '../v0.1/support/harness.ts'
import { openSite, post } from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()
const TASKS: Task[] = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../fixtures/eval-mcp/tasks.json'), 'utf8'),
).tasks
let owner = ''

beforeAll(async () => {
  await openSite(server)
  owner = await seedOwnerToken(server)
})

afterAll(async () => {
  await server.close()
})

const mcpOf = (profile: Profile) =>
  mcpOver((url, init) => server.fetch(url, init), `${HOLLWARE_URL}${PROFILES[profile]}`, owner)

function taskOf(conversation: Conversation): Task {
  const title = /"(eval (\S+) (\S+) (\S+))"/.exec(conversation.prompt)
  const template = TASKS.find((one) => one.id === title?.[2])
  if (title === null || template === undefined) throw new Error('the stub knows no such task')
  return instantiate(template, title[1] ?? '', `${title[3]}-${title[4]}`)
}

function resultOf(conversation: Conversation, at: number, ...path: string[]): string {
  const step = conversation.steps[at]
  let value: unknown = step?.kind === 'results' ? step.results[0]?.output : undefined
  for (const key of path)
    value = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
  return String(value)
}

const markdownOf = (task: Task, index: number) => {
  const [title = '', words = ''] = task.entries[index]?.contains ?? []
  return post(title, task.entries[0]?.slug ?? '', words)
}

const script =
  (profile: Profile, extra: boolean): Model =>
  async (conversation) => {
    const task = taskOf(conversation)
    const name = /"([^"]+)"/.exec(conversation.prompt)?.[1] ?? ''
    const turn = conversation.steps.length / 2
    const call = (name: string, input: Record<string, unknown>, index = 0): ToolCall => ({
      id: `call-${turn}-${index}`,
      name,
      input,
    })
    const asked = task.entries.map((entry, index) => ({
      collection: entry.collection,
      locale: entry.locale,
      slug: entry.slug,
      markdown: markdownOf(task, index),
    }))
    const entries = extra ? [...asked, { ...asked[0], slug: `${asked[0]?.slug}-extra` }] : asked
    if (profile === 'full') {
      const change = turn > 0 ? resultOf(conversation, 1, 'changeset', 'id') : ''
      if (turn === 0) return { calls: [call('create_changeset', { title: name })] }
      if (turn === 1) {
        return {
          calls: entries.map((entry, index) =>
            call('create_draft', { ...entry, changeset: change }, index),
          ),
        }
      }
      if (turn === 2) return { calls: [call('request_review', { changeset: change })] }
      return { calls: [] }
    }
    const change = turn > 0 ? resultOf(conversation, 1, 'change', 'id') : ''
    if (turn === 0) return { calls: [call('open_change', { title: name })] }
    if (turn === 1) {
      return {
        calls: [
          call('apply_change', {
            change,
            idempotencyKey: `eval-${change}`,
            patches: entries.map((entry) => ({ kind: 'create', ...entry })),
          }),
          call('apply_change', { change, idempotencyKey: `eval-${change}`, patches: [] }, 1),
        ],
      }
    }
    if (turn === 2 && !extra) return { calls: [call('commit_change', { change })] }
    return { calls: [] }
  }

describe('AC-2.2-35: eval-mcp scores both profiles offline, by what each ChangeSet holds', () => {
  it('scores a model that does each task on both profiles as a success, at under 0.2 of the definitions', async () => {
    const runs = await evaluate({
      tasks: TASKS,
      mcpOf,
      reader: mcpOf('full'),
      model: (conversation) =>
        script(
          conversation.tools.some((tool) => tool.name === 'apply_change') ? 'editorial' : 'full',
          false,
        )(conversation),
      run: 'good',
    })
    const full = summarize('full', runs)
    const editorial = summarize('editorial', runs)

    expect(
      runs.map((run) => [
        run.profile,
        run.task,
        run.success,
        run.calls,
        run.invalid,
        run.retries,
        run.reasons,
      ]),
    ).toEqual([
      ['full', 'one-post', true, 3, 0, 0, []],
      ['full', 'two-posts', true, 4, 0, 0, []],
      ['full', 'translated-post', true, 4, 0, 0, []],
      ['editorial', 'one-post', true, 4, 1, 0, []],
      ['editorial', 'two-posts', true, 4, 1, 0, []],
      ['editorial', 'translated-post', true, 4, 1, 0, []],
    ])
    expect([editorial.success, full.success, editorial.sideEffects]).toEqual([1, 1, 0])
    expect(editorial.definitionTokens / full.definitionTokens).toBeLessThan(0.2)
  })

  it('fails a model that writes an entry no task asked for and hands nothing to a person', async () => {
    const runs = await evaluate({
      tasks: TASKS.slice(0, 1),
      mcpOf,
      reader: mcpOf('full'),
      model: script('editorial', true),
      run: 'extra',
      profiles: ['editorial'],
    })
    const verdict = judge(summarize('full', []), summarize('editorial', runs))

    expect(runs.map((run) => [run.success, run.sideEffects, run.reasons])).toEqual([
      [
        false,
        1,
        [
          'blog/en/field-notes-editorial-extra-extra is in the ChangeSet and no task asked for it',
          'the ChangeSet was not handed to a person',
        ],
      ],
    ])
    expect(verdict.ok).toBe(false)
  })
})
