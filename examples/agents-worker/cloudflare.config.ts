import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig(({ mode }) => {
  if (mode === 'demo') {
    return {
      worker: {
        name: 'hollware-agents-demo',
        compatibilityDate: '2026-10-06',
        compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2'],
        entrypoint,
        workersDev: false,
        env: {
          HOLLWARE_PUBLIC_URL: bindings.text('https://cms.demo.hollware.com'),
          HOLLWARE: bindings.worker({ worker: 'hollware-demo' }),
          AI: bindings.ai(),
          AGENTS_KV: bindings.kv({ id: 'a90aca2dfdb34dabba38734409eca9d1' }),
        },
      },
    }
  }
  if (mode === 'staging') {
    return {
      worker: {
        name: 'hollware-agents-staging',
        compatibilityDate: '2026-10-06',
        compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2'],
        entrypoint,
        workersDev: false,
        env: {
          HOLLWARE_PUBLIC_URL: bindings.text('https://hollware-staging.sergioazoc.workers.dev'),
          HOLLWARE: bindings.worker({ worker: 'hollware-staging' }),
          AI: bindings.ai(),
          AGENTS_KV: bindings.kv({ id: '6bb2386eb14f40178f283ea139de1b9e' }),
        },
      },
    }
  }
  return {
    worker: {
      name: 'hollware-agents',
      compatibilityDate: '2026-10-06',
      compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2'],
      entrypoint,
      env: {
        HOLLWARE_PUBLIC_URL: bindings.text('http://localhost:5199'),
        HOLLWARE: bindings.worker({ worker: 'hollware-playground' }),
        AI: bindings.ai(),
        AGENTS_KV: bindings.kv({ id: '00000000000000000000000000000000' }),
      },
    },
  }
})
