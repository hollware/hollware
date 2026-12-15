import { describe, expect, it } from 'vite-plus/test'

import { declaredRun } from '../../src/ops/declared-run.ts'

const PARENT = 'opn_01M9PRVZEPNMS2XMNAQMBC5N60'
const PERSON = 'usr_01M9PRVZEPNMS2XMNAQMBC5N60'

const from = (values: Record<string, unknown>) =>
  declaredRun('_meta', (field) => Reflect.get(values, field))

describe('the run a client declares', () => {
  it('is nothing when the client declares none of run, parent and onBehalfOf', () => {
    expect(from({})).toBeUndefined()
  })

  it('takes a run of up to 128 letters, digits and . _ : -, a parent operation and a person', () => {
    const run = `a${'b'.repeat(126)}-`

    expect(from({ run, parent: PARENT, onBehalfOf: PERSON })).toEqual({
      run,
      parent: PARENT,
      onBehalfOf: PERSON,
    })
    expect(from({ run: 'nightly_2026.12:13' })).toEqual({
      run: 'nightly_2026.12:13',
      parent: null,
      onBehalfOf: null,
    })
  })

  it.each([
    ['a run of 129 characters', { run: 'a'.repeat(129) }, 'run'],
    ['an empty run', { run: '' }, 'run'],
    ['a run that starts with a hyphen', { run: '-nightly' }, 'run'],
    ['a run with a space', { run: 'night ly' }, 'run'],
    ['a run that is no string', { run: 7 }, 'run'],
    ['a parent of no operation', { parent: 'rev_01M9PRVZEPNMS2XMNAQMBC5N60' }, 'parent'],
    ['a parent with more after its id', { parent: `${PARENT}0` }, 'parent'],
    ['a person of no user id', { onBehalfOf: 'olga@example.com' }, 'onBehalfOf'],
    ['a person with more after its id', { onBehalfOf: `${PERSON}0` }, 'onBehalfOf'],
  ])('refuses %s as invalid_input, naming the field', (_, values, field) => {
    expect(() => from(values)).toThrow(
      expect.objectContaining({
        code: 'invalid_input',
        message: expect.stringMatching(
          new RegExp(`^The run declared in _meta is not valid: ${field}: `),
        ),
      }),
    )
  })

  it('takes the model a client claims, as an object or the JSON of one, alone or with a run', () => {
    const model = { name: 'claude-opus', version: '5.5' }

    expect(from({ model })).toEqual({ run: null, parent: null, onBehalfOf: null, model })
    expect(from({ model: JSON.stringify(model), run: 'nightly' })).toEqual({
      run: 'nightly',
      parent: null,
      onBehalfOf: null,
      model,
    })
  })

  it.each([
    ['a model without its version', { model: { name: 'claude-opus' } }],
    [
      'a model with more than a name and a version',
      { model: { name: 'a', version: '1', by: 'x' } },
    ],
    ['a model of an empty name', { model: { name: '', version: '1' } }],
    ['a model that is no JSON', { model: 'claude-opus 5.5' }],
  ])('refuses %s as invalid_input, naming the model', (_, values) => {
    expect(() => from(values)).toThrow(
      expect.objectContaining({
        code: 'invalid_input',
        message: expect.stringMatching(/^The run declared in _meta is not valid: model/),
      }),
    )
  })
})
