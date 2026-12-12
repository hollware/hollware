import { describe, expect, it } from 'vite-plus/test'
import { checkMovedFirst } from '../guards/moved-first.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readRepoFiles, readText } from '../support/repo.ts'

const MOVED = 'packages/server/src/site/moved.ts'

const FIX_SOURCE = file(
  MOVED,
  "export const UNMOVED_FIX =\n  'Upgrade to Hollware 1.15.x, run hollware move-site for every site, and only then upgrade.'\n",
)

const GUARDED = [
  'CREATE TABLE IF NOT EXISTS `_hollware_moved` (`id` integer PRIMARY KEY NOT NULL);',
  'CREATE TRIGGER IF NOT EXISTS `_hollware_moved_check`',
  'BEFORE INSERT ON `_hollware_moved`',
  "WHEN EXISTS (SELECT 1 FROM `sites` WHERE `store` <> 'site')",
  'BEGIN',
  "\tSELECT RAISE(ABORT, 'hollware: a site keeps its content in D1. Upgrade to Hollware 1.15.x, run hollware move-site for every site, and only then upgrade.');",
  'END;',
  'INSERT INTO `_hollware_moved` (`id`) VALUES (1);',
  'DROP TABLE `entries_fts`;',
  'DROP TABLE `entries`;',
].join('\n')

const check = (text: string) =>
  checkMovedFirst([file('packages/server/migrations/0064_x.sql', text)], FIX_SOURCE)

describe('moved first', () => {
  it('the migration that drops the content of D1 refuses first while a site keeps it, and tells the fix of src/site/moved.ts', () => {
    const migrations = readRepoFiles((path) =>
      /^packages\/server\/migrations\/\d{4}_.+\.sql$/.test(path),
    )
    expect(
      migrations.filter((migration) => /DROP TABLE `entries`;/.test(migration.text)),
    ).toHaveLength(1)
    expect(describeViolations(checkMovedFirst(migrations, file(MOVED, readText(MOVED))))).toEqual(
      [],
    )
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    it('accepts a migration that checks every site before it drops entries, and one that drops entries_fts alone', () => {
      expect(check(GUARDED)).toEqual([])
      expect(check('DROP TABLE `entries_fts`;')).toEqual([])
    })

    it('reports a drop of entries with no check before it', () => {
      expect(check('DROP TABLE `entries`;')).toEqual([
        {
          rule: 'moved-first/unguarded',
          file: 'packages/server/migrations/0064_x.sql',
          message:
            'drops entries before a trigger on _hollware_moved refuses while a site keeps its store in D1',
        },
      ])
      const late =
        GUARDED.replace('INSERT INTO `_hollware_moved` (`id`) VALUES (1);\n', '') +
        '\nINSERT INTO `_hollware_moved` (`id`) VALUES (1);'
      expect(check(late).map((violation) => violation.rule)).toEqual(['moved-first/unguarded'])
      expect(
        check(GUARDED.replace("`store` <> 'site'", "`store` = 'd1'")).map(
          (violation) => violation.rule,
        ),
      ).toEqual(['moved-first/unguarded'])
    })

    it('reports a check that does not tell the fix', () => {
      expect(check(GUARDED.replace('run hollware move-site', 'move'))).toEqual([
        {
          rule: 'moved-first/message',
          file: 'packages/server/migrations/0064_x.sql',
          message: `refuses without the fix of ${MOVED}: "Upgrade to Hollware 1.15.x, run hollware move-site for every site, and only then upgrade."`,
        },
      ])
    })

    it('reports a moved.ts without its fix', () => {
      expect(checkMovedFirst([], file(MOVED, 'export const OTHER = 1'))).toEqual([
        {
          rule: 'moved-first/no-fix',
          file: MOVED,
          message:
            'there is no UNMOVED_FIX: the operator is told nowhere how to move the sites first',
        },
      ])
    })
  })
})
