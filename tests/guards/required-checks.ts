import { parse } from 'yaml'
import { isRecord } from '../support/values.ts'
import type { TextFile, Violation } from './types.ts'

export function jobNames(workflow: TextFile): string[] {
  const document: unknown = parse(workflow.text)
  const jobs = isRecord(document) && isRecord(document.jobs) ? document.jobs : {}
  return Object.entries(jobs).map(([id, job]) =>
    isRecord(job) && typeof job.name === 'string' ? job.name : id,
  )
}

export function checkRequiredChecks(
  settings: TextFile,
  workflows: readonly TextFile[],
): Violation[] {
  const names = new Set(workflows.flatMap(jobNames))
  const parsed: unknown = JSON.parse(settings.text)
  const rulesets = isRecord(parsed) && Array.isArray(parsed.rulesets) ? parsed.rulesets : []
  return rulesets.flatMap((ruleset: unknown) => {
    if (!isRecord(ruleset) || !Array.isArray(ruleset.requiredChecks)) return []
    return ruleset.requiredChecks
      .filter((check: unknown) => typeof check !== 'string' || !names.has(check))
      .map((check: unknown) => ({
        rule: 'required-checks/unknown-job',
        file: settings.path,
        message: `the ruleset "${String(ruleset.name)}" requires the check "${String(check)}", which no job of .github/workflows is named: name an existing job, or GitHub refuses every push the ruleset guards`,
      }))
  })
}
