import { parseJsonc } from '../support/jsonc.ts'
import { isRecord } from '../support/values.ts'
import type { TextFile, Violation } from './types.ts'

export interface WranglerFlagsInput {
  configs: readonly TextFile[]
  workersWithoutEvents: readonly string[]
}

const OPT_OUTS = ['no_nodejs_compat', 'no_nodejs_compat_v2']

const OPT_INS = ['nodejs_compat', 'nodejs_compat_v2']

function bindsHollware(bindings: Record<string, unknown>): boolean {
  const databases = bindings.d1_databases
  return (
    Array.isArray(databases) &&
    databases.some((database) => isRecord(database) && database.binding === 'DB')
  )
}

function bindsOAuthKv(bindings: Record<string, unknown>): boolean {
  const namespaces = bindings.kv_namespaces
  return (
    Array.isArray(namespaces) &&
    namespaces.some((namespace) => isRecord(namespace) && namespace.binding === 'OAUTH_KV')
  )
}

function bindsSites(bindings: Record<string, unknown>, own: unknown): boolean {
  const objects = bindings.durable_objects
  return (
    isRecord(objects) &&
    Array.isArray(objects.bindings) &&
    objects.bindings.some(
      (binding) =>
        isRecord(binding) &&
        binding.name === 'SITES' &&
        binding.class_name === 'SiteStore' &&
        (binding.script_name === undefined || binding.script_name === own),
    )
  )
}

const DEMO = 'hollware-demo'

const DEMO_REGION = 'azure:northcentralus'

function hollwareReads(bindings: Record<string, unknown>): Record<string, unknown>[] {
  const { services } = bindings
  return Array.isArray(services)
    ? services
        .filter(isRecord)
        .filter(({ binding, entrypoint }) => binding === 'HOLLWARE' || entrypoint === 'Hollware')
    : []
}

function servesDomain(bindings: Record<string, unknown>): boolean {
  const { route, routes, workers_dev } = bindings
  return route !== undefined || workers_dev === true || (Array.isArray(routes) && routes.length > 0)
}

function regionOf({ placement }: Record<string, unknown>): string | undefined {
  const region = isRecord(placement) ? placement.region : undefined
  return typeof region === 'string' && region !== '' ? region : undefined
}

function migratesSiteStore(config: Record<string, unknown>): boolean {
  const migrations = config.migrations
  const exported = isRecord(config.exports) ? config.exports.SiteStore : undefined
  return (
    (isRecord(exported) && exported.type === 'durable-object' && exported.storage === 'sqlite') ||
    (Array.isArray(migrations) &&
      migrations.some(
        (migration) =>
          isRecord(migration) &&
          Array.isArray(migration.new_sqlite_classes) &&
          migration.new_sqlite_classes.includes('SiteStore'),
      ))
  )
}

function triggersCron(bindings: Record<string, unknown>): boolean {
  const triggers = bindings.triggers
  return isRecord(triggers) && Array.isArray(triggers.crons) && triggers.crons.length > 0
}

function consumesWithDeadLetters(bindings: Record<string, unknown>): boolean {
  const queues = bindings.queues
  if (!isRecord(queues) || !Array.isArray(queues.consumers)) return false
  const consumers = queues.consumers.filter(isRecord)
  const consumed = consumers.map((consumer) => consumer.queue)
  return consumers.some(
    (consumer) =>
      typeof consumer.dead_letter_queue === 'string' &&
      consumer.dead_letter_queue === `${String(consumer.queue)}-dlq` &&
      consumed.includes(consumer.dead_letter_queue),
  )
}

function declaresSecret(bindings: Record<string, unknown>): boolean {
  const secrets = bindings.secrets
  return (
    isRecord(secrets) &&
    Array.isArray(secrets.required) &&
    secrets.required.includes('HOLLWARE_SECRET')
  )
}

export function checkWranglerFlags(input: WranglerFlagsInput): Violation[] {
  const violations: Violation[] = []
  const excusedWithReason = new Set<string>()
  for (const config of input.configs) {
    const report = (rule: string, message: string): void => {
      violations.push({ rule: `wrangler-flags/${rule}`, file: config.path, message })
    }
    const parsed = parseJsonc(config.text)
    if (!parsed.ok || !isRecord(parsed.value)) {
      report('invalid', 'the file is not valid JSONC holding an object')
      continue
    }
    const flags = parsed.value.compatibility_flags
    const listed = Array.isArray(flags) ? flags.filter((flag) => typeof flag === 'string') : []
    const missing = OPT_OUTS.filter((flag) => !listed.includes(flag))
    if (missing.length > 0) {
      report(
        'node-compat',
        `"compatibility_flags" must list ${JSON.stringify(OPT_OUTS)}: Node.js compatibility is on by default from the 2026-08-04 compatibility date, and Hollware runs without it; missing ${JSON.stringify(missing)}`,
      )
    }
    const enabling = OPT_INS.filter((flag) => listed.includes(flag))
    if (enabling.length > 0) {
      report(
        'node-compat',
        `"compatibility_flags" turns Node.js compatibility on with ${JSON.stringify(enabling)}: Hollware runs without it`,
      )
    }
    const sites: [string, unknown][] = [
      ['the top of the config', parsed.value],
      ...(isRecord(parsed.value.env) ? Object.entries(parsed.value.env) : []).map(
        ([name, bindings]): [string, unknown] => [`env.${name}`, bindings],
      ),
    ]
    for (const [place, bindings] of sites) {
      if (!isRecord(bindings)) continue
      const deployed = { ...parsed.value, ...bindings }
      if (!servesDomain(deployed)) continue
      const reads = hollwareReads(bindings)
      if (reads.length === 0) continue
      const region = regionOf(deployed)
      if (
        region === undefined ||
        (region !== DEMO_REGION && reads.some(({ service }) => service === DEMO))
      ) {
        report(
          'placement',
          `${place} must name the region of the store it reads ("placement": { "region": … }, ${DEMO_REGION} for ${DEMO}), found ${JSON.stringify(region ?? null)}: Cloudflare runs the RPC of a service binding where its caller runs, never where the bound Worker is placed, so each read crosses the distance from the visitor to the store several times`,
        )
      }
    }
    if (bindsHollware(parsed.value)) {
      if (!listed.includes('global_fetch_strictly_public')) {
        report(
          'oauth',
          '"compatibility_flags" must list "global_fetch_strictly_public": the OAuth server fetches the metadata documents of clients over the public internet only',
        )
      }
      const environments = isRecord(parsed.value.env) ? Object.entries(parsed.value.env) : []
      const top = parsed.value
      const places: [string, Record<string, unknown>, unknown][] = [
        ['the top of the config', top, top.name],
        ...environments.flatMap(([name, bindings]): [string, Record<string, unknown>, unknown][] =>
          isRecord(bindings) && bindsHollware(bindings)
            ? [[`env.${name}`, bindings, bindings.name ?? `${String(top.name)}-${name}`]]
            : [],
        ),
      ]
      if (!migratesSiteStore(parsed.value)) {
        report(
          'sites',
          'SiteStore must be a Durable Object with SQLite storage (exports.durableObject({ storage: \'sqlite\' }) in cloudflare.config.ts, "new_sqlite_classes" in a wrangler.jsonc): each site keeps its content in a SiteStore',
        )
      }
      const excused = input.workersWithoutEvents.includes(config.path)
      const lacksEvents = places.some(
        ([, bindings]) => !triggersCron(bindings) || !consumesWithDeadLetters(bindings),
      )
      if (excused && lacksEvents) excusedWithReason.add(config.path)
      for (const [place, bindings, own] of places) {
        if (environments.length > 0 && !declaresSecret(bindings)) {
          report(
            'secrets',
            `${place} must declare the secret HOLLWARE_SECRET (bindings.secret() in cloudflare.config.ts, "secrets": { "required": [...] } in a wrangler.jsonc): without it, the generated types read the secrets of a local .dev.vars, and the types of the Worker depend on the machine`,
          )
        }
        if (!bindsOAuthKv(bindings)) {
          report(
            'oauth',
            `${place} must bind a KV namespace as "OAUTH_KV": the OAuth server keeps its clients, grants and tokens there`,
          )
        }
        if (!bindsSites(bindings, own)) {
          report(
            'sites',
            `${place} must bind the Durable Object class SiteStore of its own script as "SITES": each site keeps its content in one`,
          )
        }
        if (excused) continue
        if (!triggersCron(bindings)) {
          report(
            'events',
            `${place} must declare a cron trigger: it publishes the scheduled entries whose time has come`,
          )
        }
        if (!consumesWithDeadLetters(bindings)) {
          report(
            'events',
            `${place} must consume a queue with a "dead_letter_queue" named <queue>-dlq, and consume that one too: it delivers the publication events, and keeps the ones it gave up on for the admin to send again`,
          )
        }
      }
    }
    if (!config.path.startsWith('templates/') && parsed.value.send_metrics !== false) {
      report(
        'send-metrics',
        `"send_metrics" must be false (sendMetrics: false in the wrangler.config.ts beside a cloudflare.config.ts), so no wrangler command of this repository sends telemetry, found ${JSON.stringify(parsed.value.send_metrics)}`,
      )
    }
  }
  for (const path of input.workersWithoutEvents) {
    if (!excusedWithReason.has(path)) {
      violations.push({
        rule: 'wrangler-flags/stale-exception',
        file: 'tests/guards/exceptions.ts',
        message: `WORKERS_WITHOUT_EVENTS names ${path}, which is no Worker of Hollware without its cron trigger or dead-letter queue: remove it`,
      })
    }
  }
  return violations
}
