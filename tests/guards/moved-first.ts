import type { TextFile, Violation } from './types.ts'

const DROPS_ENTRIES = /DROP TABLE [`"]?entries[`"]?\s*;/i
const CHECKS =
  /BEFORE INSERT ON `_hollware_moved`\s+WHEN EXISTS \(SELECT 1 FROM `sites` WHERE `store` <> 'site'\)/
const INSERTS = 'INSERT INTO `_hollware_moved`'
const RAISES = /RAISE\(ABORT, '([^']*)'\)/
const FIX = /export const UNMOVED_FIX =\s*'([^']+)'/

export function checkMovedFirst(migrations: readonly TextFile[], moved: TextFile): Violation[] {
  const fix = FIX.exec(moved.text)?.[1]
  if (fix === undefined) {
    return [
      {
        rule: 'moved-first/no-fix',
        file: moved.path,
        message:
          'there is no UNMOVED_FIX: the operator is told nowhere how to move the sites first',
      },
    ]
  }
  const violations: Violation[] = []
  for (const migration of migrations) {
    const drop = DROPS_ENTRIES.exec(migration.text)?.index
    if (drop === undefined) continue
    const insert = migration.text.indexOf(INSERTS)
    if (!CHECKS.test(migration.text) || insert < 0 || insert > drop) {
      violations.push({
        rule: 'moved-first/unguarded',
        file: migration.path,
        message:
          'drops entries before a trigger on _hollware_moved refuses while a site keeps its store in D1',
      })
      continue
    }
    if (RAISES.exec(migration.text)?.[1]?.endsWith(fix) !== true) {
      violations.push({
        rule: 'moved-first/message',
        file: migration.path,
        message: `refuses without the fix of ${moved.path}: "${fix}"`,
      })
    }
  }
  return violations
}
