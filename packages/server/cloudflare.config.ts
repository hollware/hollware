import { bindings, defineConfig, exports } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'hollware-server-tests',
    compatibilityDate: '2026-10-06',
    compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2', 'global_fetch_strictly_public'],
    entrypoint: 'tests/worker.ts',
    env: {
      OAUTH_KV: bindings.kv({ id: '00000000000000000000000000000000' }),
      MEDIA: bindings.r2({ name: 'hollware-server-tests' }),
      BACKUPS: bindings.r2({ name: 'hollware-server-tests-backups' }),
      DB: bindings.d1({
        name: 'hollware-server-tests',
        id: '00000000-0000-0000-0000-000000000000',
      }),
      SITES: bindings.durableObject({ worker: 'hollware-server-tests', exportName: 'SiteStore' }),
    },
    exports: {
      SiteStore: exports.durableObject({ storage: 'sqlite' }),
    },
  },
})
