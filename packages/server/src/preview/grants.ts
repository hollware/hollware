import {
  canSignPreviews,
  generatePreviewTicket,
  hashPersonalToken,
  isPreviewTicket,
  newId,
  PREVIEW_TICKET_TTL_SECONDS,
  type PreviewTarget,
} from '@hollware/core'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { connect, type D1Like } from '../db/d1.ts'
import { previewGrants } from '../db/schema.ts'
import type { Clock, PreviewGrants } from '../ports.ts'

export function previewGrantsOf(
  db: D1Like,
  clock: Clock,
  secret: string | undefined,
): PreviewGrants | null {
  if (!canSignPreviews(secret)) return null
  return {
    mint: async (grant) => {
      const now = clock.now()
      const ticket = generatePreviewTicket()
      const expiresAt = new Date(now.getTime() + PREVIEW_TICKET_TTL_SECONDS * 1000).toISOString()
      await connect(db)
        .insert(previewGrants)
        .values({
          id: newId('pvg'),
          siteId: grant.site,
          changesetId: 'changeset' in grant.target ? grant.target.changeset : null,
          entryId: 'entry' in grant.target ? grant.target.entry : null,
          generation: 'changeset' in grant.target ? grant.target.generation : 0,
          origin: grant.origin,
          hash: await hashPersonalToken(ticket),
          expiresAt,
          redeemedAt: null,
          createdBy: grant.createdBy,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        })
      return { ticket, expiresAt }
    },
  }
}

export async function redeemTicket(
  db: D1Like,
  input: {
    readonly site: string
    readonly ticket: string
    readonly origin: string
    readonly now: Date
  },
): Promise<PreviewTarget | null> {
  if (!isPreviewTicket(input.ticket)) return null
  const at = input.now.toISOString()
  const [row] = await connect(db)
    .update(previewGrants)
    .set({ redeemedAt: at, updatedAt: at })
    .where(
      and(
        eq(previewGrants.hash, await hashPersonalToken(input.ticket)),
        eq(previewGrants.siteId, input.site),
        eq(previewGrants.origin, input.origin),
        isNull(previewGrants.redeemedAt),
        gt(previewGrants.expiresAt, at),
      ),
    )
    .returning({
      changeset: previewGrants.changesetId,
      entry: previewGrants.entryId,
      generation: previewGrants.generation,
    })
  if (row === undefined) return null
  if (row.entry !== null) return { entry: row.entry }
  return row.changeset === null ? null : { changeset: row.changeset, generation: row.generation }
}
