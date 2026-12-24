import { bindings, defineConfig, exports } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'hollware-conformance',
    compatibilityDate: '2026-10-06',
    compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2', 'global_fetch_strictly_public'],
    entrypoint,
    env: {
      HOLLWARE_PUBLIC_URL: bindings.text('http://127.0.0.1:8790'),
      OAUTH_KV: bindings.kv({ id: '00000000000000000000000000000000' }),
      SITES: bindings.durableObject({ worker: 'hollware-conformance', exportName: 'SiteStore' }),
      DB: bindings.d1({ name: 'hollware-conformance', id: '00000000-0000-0000-0000-000000000000' }),
    },
    exports: {
      SiteStore: exports.durableObject({ storage: 'sqlite' }),
    },
  },
})
