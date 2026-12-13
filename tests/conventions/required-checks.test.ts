import { describe, expect, it } from 'vite-plus/test'
import { checkRequiredChecks } from '../guards/required-checks.ts'
import { describeViolations } from '../guards/types.ts'
import { file, json } from '../support/fixtures.ts'
import { readRepoFiles, readText } from '../support/repo.ts'

const SETTINGS = '.github/settings.json'

const settings = (requiredChecks: string[]) =>
  file(SETTINGS, json({ rulesets: [{ name: 'release', requiredChecks }, { name: 'main' }] }))

const ci = file(
  '.github/workflows/ci.yml',
  ['jobs:', '  local-checks:', '    name: Local checks', '  preview:', '    runs-on: x', ''].join(
    '\n',
  ),
)

describe('self-test: required checks', () => {
  it('lets a ruleset require a job by its name, or by its id when it has none', () => {
    expect(checkRequiredChecks(settings(['Local checks', 'preview']), [ci])).toEqual([])
  })

  it('refuses a ruleset that requires a check no job is named', () => {
    expect(checkRequiredChecks(settings(['Check']), [ci])).toEqual([
      {
        rule: 'required-checks/unknown-job',
        file: SETTINGS,
        message:
          'the ruleset "release" requires the check "Check", which no job of .github/workflows is named: name an existing job, or GitHub refuses every push the ruleset guards',
      },
    ])
    expect(checkRequiredChecks(settings(['local-checks']), [ci])).toHaveLength(1)
  })
})

describe('required checks', () => {
  it('holds for the repository', () => {
    const workflows = readRepoFiles((path) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path))
    const violations = checkRequiredChecks(file(SETTINGS, readText(SETTINGS)), workflows)
    expect(describeViolations(violations)).toEqual([])
  })
})
