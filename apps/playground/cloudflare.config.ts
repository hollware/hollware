import { bindings, defineConfig, exports, triggers } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig(({ mode }) => {
  if (mode === 'demo') {
    return {
      worker: {
        name: 'hollware-demo',
        compatibilityDate: '2026-10-06',
        compatibilityFlags: [
          'no_nodejs_compat',
          'no_nodejs_compat_v2',
          'global_fetch_strictly_public',
        ],
        entrypoint,
        placement: { mode: 'smart' },
        observability: { enabled: true, headSamplingRate: 1 },
        domains: ['cms.demo.hollware.com'],
        assets: { runWorkerFirst: ['/*', '!/admin/assets/*'] },
        triggers: [
          triggers.scheduled({ schedule: '* * * * *' }),
          triggers.queue({
            name: 'hollware-demo-events',
            maxRetries: 5,
            deadLetterQueue: 'hollware-demo-events-dlq',
          }),
          triggers.queue({ name: 'hollware-demo-events-dlq' }),
        ],
        env: {
          HOLLWARE_SECRET: bindings.secret(),
          HOLLWARE_PUBLIC_URL: bindings.text('https://cms.demo.hollware.com'),
          HOLLWARE_EMBEDDING_MODEL: bindings.text('@cf/baai/bge-m3'),
          HOLLWARE_EMAIL_FROM: bindings.text('Hollware <no-reply@hollware.com>'),
          EMAIL: bindings.sendEmail({ allowedSenderAddresses: ['no-reply@hollware.com'] }),
          AI: bindings.ai(),
          VECTORIZE: bindings.vectorize({ name: 'hollware-demo-bge-m3' }),
          MEDIA: bindings.r2({ name: 'hollware-demo-media' }),
          IMAGES: bindings.images(),
          AGENTS: bindings.worker({ worker: 'hollware-agents-demo', exportName: 'HollwareAgents' }),
          OAUTH_KV: bindings.kv({ id: 'f4b6a249127848139b0cb6c400ce0e0c' }),
          HOLLWARE_RATE_LIMIT: bindings.rateLimit({
            namespace: '1101',
            simple: { limit: 60, period: 60 },
          }),
          SITES: bindings.durableObject({ worker: 'hollware-demo', exportName: 'SiteStore' }),
          DB: bindings.d1({ name: 'hollware-demo', id: 'c11a42ee-5cf6-4809-911b-bd941affca6e' }),
          EVENTS: bindings.queue({ name: 'hollware-demo-events' }),
          ASSETS: bindings.assets(),
        },
        exports: {
          SiteStore: exports.durableObject({ storage: 'sqlite' }),
        },
      },
    }
  }
  if (mode === 'staging') {
    return {
      worker: {
        name: 'hollware-staging',
        compatibilityDate: '2026-10-06',
        compatibilityFlags: [
          'no_nodejs_compat',
          'no_nodejs_compat_v2',
          'global_fetch_strictly_public',
        ],
        entrypoint,
        workersDev: true,
        placement: { mode: 'smart' },
        observability: { enabled: true, headSamplingRate: 1 },
        assets: { runWorkerFirst: ['/*', '!/admin/assets/*'] },
        triggers: [
          triggers.scheduled({ schedule: '* * * * *' }),
          triggers.queue({
            name: 'hollware-staging-events',
            maxRetries: 5,
            deadLetterQueue: 'hollware-staging-events-dlq',
          }),
          triggers.queue({ name: 'hollware-staging-events-dlq' }),
        ],
        env: {
          HOLLWARE_SECRET: bindings.secret(),
          HOLLWARE_PUBLIC_URL: bindings.text('https://hollware-staging.sergioazoc.workers.dev'),
          HOLLWARE_EMBEDDING_MODEL: bindings.text('@cf/baai/bge-m3'),
          AGENTS: bindings.worker({
            worker: 'hollware-agents-staging',
            exportName: 'HollwareAgents',
          }),
          AI: bindings.ai(),
          VECTORIZE: bindings.vectorize({ name: 'hollware-staging-bge-m3' }),
          MEDIA: bindings.r2({ name: 'hollware-staging-media' }),
          IMAGES: bindings.images(),
          OAUTH_KV: bindings.kv({ id: 'e85a150e74794fd6a8d5d83625d6e0ed' }),
          HOLLWARE_RATE_LIMIT: bindings.rateLimit({
            namespace: '1201',
            simple: { limit: 60, period: 60 },
          }),
          SITES: bindings.durableObject({ worker: 'hollware-staging', exportName: 'SiteStore' }),
          DB: bindings.d1({ name: 'hollware-staging', id: '64b0a941-34ed-4da9-b439-22fcfd15d12a' }),
          EVENTS: bindings.queue({ name: 'hollware-staging-events' }),
          ASSETS: bindings.assets(),
        },
        exports: {
          SiteStore: exports.durableObject({ storage: 'sqlite' }),
        },
      },
    }
  }
  return {
    worker: {
      name: 'hollware-playground',
      compatibilityDate: '2026-10-06',
      compatibilityFlags: [
        'no_nodejs_compat',
        'no_nodejs_compat_v2',
        'global_fetch_strictly_public',
      ],
      entrypoint,
      observability: { enabled: true, headSamplingRate: 1 },
      assets: { runWorkerFirst: ['/*', '!/admin/assets/*'] },
      triggers: [
        triggers.scheduled({ schedule: '* * * * *' }),
        triggers.queue({
          name: 'hollware-playground-events',
          maxRetries: 5,
          deadLetterQueue: 'hollware-playground-events-dlq',
        }),
        triggers.queue({ name: 'hollware-playground-events-dlq' }),
      ],
      env: {
        HOLLWARE_PUBLIC_URL: bindings.text('http://localhost:5199'),
        HOLLWARE_SECRET: bindings.secret(),
        EVENTS: bindings.queue({ name: 'hollware-playground-events' }),
        ASSETS: bindings.assets(),
        OAUTH_KV: bindings.kv({ id: '00000000000000000000000000000000' }),
        HOLLWARE_RATE_LIMIT: bindings.rateLimit({
          namespace: '1001',
          simple: { limit: 60, period: 60 },
        }),
        SITES: bindings.durableObject({ worker: 'hollware-playground', exportName: 'SiteStore' }),
        DB: bindings.d1({
          name: 'hollware-playground',
          id: '00000000-0000-0000-0000-000000000000',
        }),
        MEDIA: bindings.r2({ name: 'hollware-playground-media' }),
        BACKUPS: bindings.r2({ name: 'hollware-playground-backups' }),
        IMAGES: bindings.images(),
        PROBE: bindings.worker({ worker: 'hollware-playground', exportName: 'Probe' }),
        OPS: bindings.worker({ worker: 'hollware-playground', exportName: 'HollwareOps' }),
      },
      exports: {
        SiteStore: exports.durableObject({ storage: 'sqlite' }),
      },
    },
  }
})
