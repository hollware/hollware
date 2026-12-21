import { bindings, defineConfig, exports, triggers } from 'cf/config'
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'my-hollware',
    compatibilityDate: '2026-10-06',
    compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2', 'global_fetch_strictly_public'],
    entrypoint,
    observability: { enabled: true, headSamplingRate: 1 },
    assets: { runWorkerFirst: ['/*', '!/admin/assets/*'] },
    triggers: [
      triggers.scheduled({ schedule: '* * * * *' }),
      triggers.queue({
        name: 'hollware-events',
        maxRetries: 5,
        deadLetterQueue: 'hollware-events-dlq',
      }),
      triggers.queue({ name: 'hollware-events-dlq' }),
    ],
    env: {
      HOLLWARE_PUBLIC_URL: bindings.text('http://localhost:5199'),
      EVENTS: bindings.queue({ name: 'hollware-events' }),
      ASSETS: bindings.assets(),
      OAUTH_KV: bindings.kv(),
      HOLLWARE_RATE_LIMIT: bindings.rateLimit({
        namespace: '1001',
        simple: { limit: 60, period: 60 },
      }),
      SITES: bindings.durableObject({ worker: 'my-hollware', exportName: 'SiteStore' }),
      DB: bindings.d1({ name: 'my-hollware' }),
      MEDIA: bindings.r2({ name: 'my-hollware-media' }),
      BACKUPS: bindings.r2({ name: 'my-hollware-backups' }),
      IMAGES: bindings.images(),
    },
    exports: {
      SiteStore: exports.durableObject({ storage: 'sqlite' }),
    },
  },
})
