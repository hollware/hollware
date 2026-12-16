import * as z from 'zod'
import {
  changesetId,
  entryId,
  grantId,
  idempotencyKey,
  operationReceipt,
  revisionId,
} from './schemas.ts'
import { defineOperation } from './types.ts'

export const EVIDENCE_LIMITS = { findings: 50, message: 1000, check: 64, page: 50 } as const

const evidenceSnapshot = z
  .string()
  .regex(/^v1\.\d+\.[0-9a-f]{64}\.\d+\.\d+\.[0-9a-f]{64}$/)
  .describe(
    'The evidence.snapshot get_changeset gave: the ChangeSet and the site you checked, ending with the digest of what get_changeset read.',
  )

const checkName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._/-]*$/)
  .max(EVIDENCE_LIMITS.check)
  .describe('What was checked, such as reviewer, a11y or links.')

const evidenceVerdict = z
  .enum(['pass', 'fail', 'warn', 'error'])
  .describe('pass, fail, warn, or error when the check could not run.')

const finding = z.strictObject({
  severity: z.enum(['error', 'warning', 'info']),
  entry: entryId.optional(),
  section: z.string().max(200).optional(),
  path: z.string().max(500).optional(),
  message: z.string().min(1).max(EVIDENCE_LIMITS.message),
})

const coveredItem = z.strictObject({
  entry: entryId,
  revision: revisionId
    .nullable()
    .describe('The revision of the entry in the ChangeSet you checked; null for one it keeps.'),
})

const evidenceId = z
  .string()
  .regex(/^evd_[0-9A-HJKMNP-TV-Z]{26}$/)
  .describe('The id of a piece of evidence (evd_…).')

const staleReason = z
  .enum(['changed', 'production_moved', 'definition_changed', 'build_changed', 'trust_revoked'])
  .describe(
    'changed: the ChangeSet changed; production_moved: the site published something; definition_changed: the definition of the site changed; build_changed: another build of Hollware runs; trust_revoked: the grant it was recorded under was revoked.',
  )

const producer = z.object({
  kind: z.enum(['person', 'agent']),
  user: z.string().describe('The user who recorded it, as its credential proved.'),
  agent: z.string().nullable().describe('The agent it named, or null.'),
  grant: grantId.nullable().describe('The grant it was recorded under, or null.'),
  onBehalfOf: z.string().nullable().describe('The person it acted for, or null.'),
  independent: z
    .boolean()
    .describe(
      'true when neither the producer nor the person it acted for wrote, ported, rebased or asked for the review of the ChangeSet.',
    ),
})

const contributor = z.object({
  user: z
    .string()
    .nullable()
    .describe('The user whose credential made a change, or null when no credential is known.'),
  credential: z.string().nullable().describe('The token or grant it used, or null.'),
  grant: grantId.nullable(),
  agent: z.string().nullable(),
  onBehalfOf: z.string().nullable(),
  operations: z.array(z.string()).describe('The operations it changed the ChangeSet with.'),
})

const evidence = z.object({
  id: evidenceId,
  check: z.string(),
  verdict: evidenceVerdict,
  findings: z.array(finding),
  coverage: z.object({
    items: z.array(coveredItem),
    complete: z.boolean().describe('true when it covers every entry at its revision.'),
  }),
  producer,
  model: z
    .object({ name: z.string(), version: z.string(), issuer: z.string() })
    .nullable()
    .describe('The model its client claimed, never verified, and who claimed it.'),
  tool: z.string().nullable().describe('The tool its producer claimed.'),
  toolVersion: z.string().nullable(),
  build: z.object({ hollware: z.string(), pipeline: z.string() }),
  generation: z.number().int(),
  state: z.enum(['current', 'stale']),
  staleBecause: staleReason.nullable(),
  recordedAt: z.string(),
})

export const changesetEvidence = z
  .object({
    snapshot: evidenceSnapshot,
    current: z.number().int().min(0),
    stale: z.number().int().min(0),
  })
  .describe(
    'With ok: the snapshot to record evidence against, and how many pieces of evidence are current or stale. Evidence informs the person who decides; it never approves or activates anything.',
  )

export const recordEvidence = defineOperation({
  name: 'record_evidence',
  title: 'Record evidence on a ChangeSet',
  description:
    'Records what a check found on an open ChangeSet, for the person who decides on it to read: it approves, activates and publishes nothing. Give the evidence.snapshot get_changeset gave and the entries you checked at their revisions: stale when the ChangeSet, what the site publishes or its definition moved since, and the evidence is not recorded. The producer is who your credential proves, never what you declare; the model your client claims is shown as claimed. A grant made for one ChangeSet records only on it.',
  input: z.strictObject({
    idempotencyKey,
    changeset: changesetId,
    snapshot: evidenceSnapshot,
    check: checkName,
    verdict: evidenceVerdict,
    findings: z.array(finding).max(EVIDENCE_LIMITS.findings).default([]),
    coverage: z.array(coveredItem).min(1).max(1000).describe('The entries you checked.'),
    tool: z.string().min(1).max(100).optional(),
    toolVersion: z.string().min(1).max(100).optional(),
  }),
  output: z.object({
    receipt: operationReceipt,
    outcome: z.enum(['recorded', 'stale', 'not_found', 'not_open', 'not_covered']),
    evidence: evidence.optional(),
    snapshot: evidenceSnapshot.optional().describe('With stale: the snapshot to check again.'),
    uncovered: z
      .array(coveredItem)
      .optional()
      .describe('With not_covered: the entries of the coverage the ChangeSet does not hold so.'),
  }),
  scopes: ['review:comment'],
  effect: 'write',
  outcomes: {
    recorded: { isError: false },
    stale: { isError: true },
    not_found: { isError: true },
    not_open: { isError: true },
    not_covered: { isError: true },
  },
})

export const listEvidence = defineOperation({
  name: 'list_evidence',
  title: 'List the evidence of a ChangeSet',
  description:
    'Lists the evidence recorded on a ChangeSet, newest first, each with its producer, whether it is independent of who changed the ChangeSet, the model claimed, its coverage and whether it is current: evidence goes stale once the ChangeSet, what the site publishes, its definition or the build of Hollware moves, or its grant is revoked, and nothing makes it current again. contributors are everyone whose credential changed the ChangeSet. Evidence only informs the person who decides.',
  input: z.strictObject({
    changeset: changesetId,
    includeStale: z.boolean().default(false).describe('Also the stale evidence.'),
    cursor: evidenceId.optional().describe('The nextCursor of an answer.'),
    limit: z.number().int().min(1).max(EVIDENCE_LIMITS.page).default(20),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    snapshot: evidenceSnapshot.optional(),
    evidence: z.array(evidence).optional(),
    contributors: z.array(contributor).optional(),
    nextCursor: evidenceId.nullable().optional(),
  }),
  scopes: ['review:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})
