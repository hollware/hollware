import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { afterAll, describe, expect, it } from 'vite-plus/test'

const packageDir = join(import.meta.dirname, '..')
const drizzleKit = join(packageDir, 'node_modules/.bin/drizzle-kit')

mkdirSync(join(packageDir, '.vitest'), { recursive: true })
const scratch = mkdtempSync(join(packageDir, '.vitest', 'drizzle-kit-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

function listFiles(root: string, directory = root): string[] {
  return readdirSync(directory)
    .flatMap((name) => {
      const file = join(directory, name)
      return statSync(file).isDirectory() ? listFiles(root, file) : [relative(root, file)]
    })
    .sort()
}

function generateOnCopy(name: string, schemaFile: string, extraArgs: string[] = []) {
  const workdir = join(scratch, name)
  const out = join(workdir, 'migrations')
  mkdirSync(workdir)
  cpSync(join(packageDir, 'migrations'), out, { recursive: true })
  const config = join(workdir, 'drizzle.config.ts')
  writeFileSync(
    config,
    `import { defineConfig } from 'drizzle-kit'\n` +
      `export default defineConfig({ dialect: 'sqlite', schema: ${JSON.stringify(schemaFile)}, out: ${JSON.stringify(relative(packageDir, out))} })\n`,
  )
  const before = listFiles(out)
  const stdout = execFileSync(drizzleKit, ['generate', '--config', config, ...extraArgs], {
    cwd: packageDir,
    encoding: 'utf8',
  })
  return { out, before, after: listFiles(out), stdout }
}

describe('migrations/ and src/db/schema.ts', { timeout: 60_000 }, () => {
  it('describe the same schema: drizzle-kit finds nothing to migrate', () => {
    const run = generateOnCopy('no-change', join(packageDir, 'src/db/schema.ts'))

    expect(run.before).toEqual([
      '0000_init.sql',
      '0001_core.sql',
      '0002_append_only.sql',
      '0003_events_and_schedules.sql',
      '0004_identity.sql',
      '0005_reviews.sql',
      '0006_people_across_sites.sql',
      '0007_read_tokens.sql',
      '0008_search.sql',
      '0009_embeddings.sql',
      '0010_review_comments.sql',
      '0011_structure.sql',
      '0012_site_secrets.sql',
      '0013_site_events.sql',
      '0014_entry_trash.sql',
      '0015_site_changes_append_only.sql',
      '0016_audit_log.sql',
      '0017_assets.sql',
      '0018_unpublishes.sql',
      '0019_redirects.sql',
      '0020_asset_widths.sql',
      '0021_review_rejected.sql',
      '0022_revision_code_words.sql',
      '0023_site_analytics.sql',
      '0024_review_events.sql',
      '0025_abandoned_events.sql',
      '0026_entry_purges.sql',
      '0027_anonymizations.sql',
      '0028_federation.sql',
      '0029_review_items.sql',
      '0030_review_items_backfill.sql',
      '0031_agents.sql',
      '0032_roles_and_invitations.sql',
      '0033_media_files.sql',
      '0034_uploads.sql',
      '0035_upload_claims.sql',
      '0036_entry_tree.sql',
      '0037_content_version.sql',
      '0038_content_version_triggers.sql',
      '0039_schedule_groups.sql',
      '0040_presence.sql',
      '0041_review_requester.sql',
      '0042_site_store.sql',
      '0043_agent_grants_review.sql',
      '0044_site_fence.sql',
      '0045_anonymizations_unfenced.sql',
      '0046_retire_d1_copy.sql',
      '0047_changeset_columns.sql',
      '0048_changesets.sql',
      '0049_changeset_items.sql',
      '0050_changeset_generation.sql',
      '0051_preview_grants.sql',
      '0052_preview_entry.sql',
      '0053_activation_seq.sql',
      '0054_changeset_reviews.sql',
      '0055_session_passkey.sql',
      '0056_releases.sql',
      '0057_activation_receipts.sql',
      '0058_activation_jobs.sql',
      '0059_release_rollback.sql',
      '0060_session_method.sql',
      '0061_trash_generation.sql',
      '0062_published_translation_group.sql',
      '0063_changeset_items_delete.sql',
      '0064_d1_without_content.sql',
      '0065_hard_limits.sql',
      '0066_delegation_grants.sql',
      '0067_changeset_review_grants.sql',
      '0068_review_grant_snapshot.sql',
      '0069_sign_ins_since.sql',
      '0070_retention_fence.sql',
      '0071_grant_cleanups.sql',
      '0072_grant_cleanups_rejoin.sql',
      '0073_admin_sign_out.sql',
      '0074_pending_admin_origins.sql',
      '0075_token_bounds.sql',
      'meta/0000_snapshot.json',
      'meta/0001_snapshot.json',
      'meta/0002_snapshot.json',
      'meta/0003_snapshot.json',
      'meta/0004_snapshot.json',
      'meta/0005_snapshot.json',
      'meta/0006_snapshot.json',
      'meta/0007_snapshot.json',
      'meta/0008_snapshot.json',
      'meta/0009_snapshot.json',
      'meta/0010_snapshot.json',
      'meta/0011_snapshot.json',
      'meta/0012_snapshot.json',
      'meta/0013_snapshot.json',
      'meta/0014_snapshot.json',
      'meta/0015_snapshot.json',
      'meta/0016_snapshot.json',
      'meta/0017_snapshot.json',
      'meta/0018_snapshot.json',
      'meta/0019_snapshot.json',
      'meta/0020_snapshot.json',
      'meta/0021_snapshot.json',
      'meta/0022_snapshot.json',
      'meta/0023_snapshot.json',
      'meta/0024_snapshot.json',
      'meta/0025_snapshot.json',
      'meta/0026_snapshot.json',
      'meta/0027_snapshot.json',
      'meta/0028_snapshot.json',
      'meta/0029_snapshot.json',
      'meta/0030_snapshot.json',
      'meta/0031_snapshot.json',
      'meta/0032_snapshot.json',
      'meta/0033_snapshot.json',
      'meta/0034_snapshot.json',
      'meta/0035_snapshot.json',
      'meta/0036_snapshot.json',
      'meta/0037_snapshot.json',
      'meta/0038_snapshot.json',
      'meta/0039_snapshot.json',
      'meta/0040_snapshot.json',
      'meta/0041_snapshot.json',
      'meta/0042_snapshot.json',
      'meta/0043_snapshot.json',
      'meta/0044_snapshot.json',
      'meta/0045_snapshot.json',
      'meta/0046_snapshot.json',
      'meta/0047_snapshot.json',
      'meta/0048_snapshot.json',
      'meta/0049_snapshot.json',
      'meta/0050_snapshot.json',
      'meta/0051_snapshot.json',
      'meta/0052_snapshot.json',
      'meta/0053_snapshot.json',
      'meta/0054_snapshot.json',
      'meta/0055_snapshot.json',
      'meta/0056_snapshot.json',
      'meta/0057_snapshot.json',
      'meta/0058_snapshot.json',
      'meta/0059_snapshot.json',
      'meta/0060_snapshot.json',
      'meta/0061_snapshot.json',
      'meta/0062_snapshot.json',
      'meta/0063_snapshot.json',
      'meta/0064_snapshot.json',
      'meta/0065_snapshot.json',
      'meta/0066_snapshot.json',
      'meta/0067_snapshot.json',
      'meta/0068_snapshot.json',
      'meta/0069_snapshot.json',
      'meta/0070_snapshot.json',
      'meta/0071_snapshot.json',
      'meta/0072_snapshot.json',
      'meta/0073_snapshot.json',
      'meta/0074_snapshot.json',
      'meta/0075_snapshot.json',
      'meta/_journal.json',
    ])
    expect(run.stdout).toContain('No schema changes, nothing to migrate')
    expect(run.after).toEqual(run.before)
  })

  it('chain the snapshots: a new nullable column of tokens is one ALTER TABLE, with no rebuild', () => {
    const db = join(scratch, 'db')
    cpSync(join(packageDir, 'src/db'), db, { recursive: true })
    const schemaFile = join(db, 'schema.ts')
    const original = readFileSync(schemaFile, 'utf8')
    const changed = original.replace(
      "label: text('label').notNull(),",
      "label: text('label').notNull(),\n    note: text('note'),",
    )
    expect(changed).not.toBe(original)
    writeFileSync(schemaFile, changed)

    const run = generateOnCopy('drift', schemaFile, ['--name', 'drift'])

    expect(run.after.filter((file) => !run.before.includes(file))).toEqual([
      '0076_drift.sql',
      'meta/0076_snapshot.json',
    ])
    expect(readFileSync(join(run.out, '0076_drift.sql'), 'utf8')).toBe(
      'ALTER TABLE `tokens` ADD `note` text;',
    )
  })
})
