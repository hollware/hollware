import type { OperationByName, OperationName, ResolvedSite } from '@hollware/core'
import type * as z from 'zod'
import type { Principal } from '../auth/types.ts'
import type {
  AnalyticsSources,
  Backups,
  Clock,
  ContentStore,
  Media,
  GrantSecrets,
  Members,
  OperationStamp,
  PreviewGrants,
  RunDeclaration,
  Semantic,
  Structure,
  View,
  WriteLimiter,
} from '../ports.ts'

/** What a handler gets besides its input. Adapters build it; handlers never see a request. */
export interface OperationContext {
  readonly site: ResolvedSite
  readonly principal: Principal
  /** `head` over MCP, `published` over RPC. */
  readonly view: View
  readonly store: ContentStore
  readonly clock: Clock
  /** What the client said about itself; writes record it as the actor's meta. */
  readonly client: Readonly<Record<string, unknown>> | null
  readonly requestId: string
  /**
   * Called with the ids of the events that a write committed to the outbox, so that they reach
   * the Queue now rather than at the next sweep of the cron trigger. Absent in tests.
   */
  readonly notify?: (eventIds: readonly string[]) => void
  /** The model and the vector index, when the Worker has both; absent or `null` without. */
  readonly semantic?: Semantic | null
  /**
   * The analytics connections of the sites, where an operation may read or change them;
   * absent or `null` over RPC.
   */
  readonly analytics?: AnalyticsSources | null
  /** The structure of the sites, where an operation may change it; absent over RPC. */
  readonly structure?: Structure
  /** The images of the site, when the Worker has their R2 bucket; absent or `null` without. */
  readonly media?: Media | null
  /**
   * A site reads: RPC and the read API, whatever the view, a preview of a draft included. A
   * reader sees the URL of each image where content wrote `asset:`; an agent over MCP sees what it
   * wrote.
   */
  readonly reader?: boolean
  /** Where the daily backups of the site are; absent or `null` when there is no bucket for them. */
  readonly backups?: Backups | null
  /** The links that open a ChangeSet's candidate; absent or `null` without `HOLLWARE_SECRET`. */
  readonly previews?: PreviewGrants | null
  /** Seals what an answer hands back but must not show, under `HOLLWARE_SECRET`. */
  readonly sealer?: {
    seal(value: string, name: string): Promise<string>
    unseal(sealed: string, name: string): Promise<string | null>
  }
  /**
   * Whether every change leaves its receipt in the site, under its idempotency key: set by the
   * gateway and HollwareOps; absent where an adapter is tested without a site.
   */
  readonly receipts?: boolean
  /**
   * The version of the definition `site` was compiled from, set by the boundary for a site the
   * Worker serves: a publication judged against it is refused once the site's store holds another.
   */
  readonly definitionVersion?: number
  /** The cron trigger runs it: it is judged by the definition of `site`, or left for a later run. */
  readonly scheduled?: true
  /** The run, parent operation and person a client declared for this call; absent when it declared none. */
  readonly run?: RunDeclaration
  /** Who the members of the sites are, so a change made for a person checks that they are one. */
  readonly members?: Members
  /** The secrets of the grants, which revoke_grant ends; absent where no D1 holds them. */
  readonly grants?: GrantSecrets
  /** How many writes each principal of a site may make, where the Worker has a rate limit. */
  readonly writes?: WriteLimiter | null
  /** The receipt this change runs under, where it takes one. */
  readonly receipt?: OperationStamp
  /** The scheduled unpublication the cron trigger runs: once it was replaced, nothing is written. */
  readonly due?: string
  /** What was asked for a later time takes the entry down with its warnings accepted. */
  readonly warningsAccepted?: true
  /** The ChangeSet as its grant was checked against it: a read of it that moved since is refused. */
  readonly pinned?: Pinned
}

export interface Pinned {
  readonly changeset: string
  readonly generation: number
  readonly hash: string
}

/** The handler of one operation: its parsed input in, its output out. */
export type OperationHandler<Name extends OperationName> = (
  input: z.output<OperationByName<Name>['input']>,
  context: OperationContext,
) => Promise<z.output<OperationByName<Name>['output']>>

/** One handler for every operation. */
export type Handlers = { readonly [Name in OperationName]: OperationHandler<Name> }

export function defineHandlers(handlers: Handlers): Handlers {
  return handlers
}

export type Reading = Pick<OperationContext, 'site' | 'view' | 'reader'> & {
  readonly store: Omit<ContentStore, 'requestReview' | 'within'>
}
