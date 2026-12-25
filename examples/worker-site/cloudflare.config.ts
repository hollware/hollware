import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig(({ mode }) => {
  if (mode === 'demo') {
    return {
      worker: {
        name: 'hollware-worker-site-demo',
        compatibilityDate: '2026-10-06',
        compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2'],
        entrypoint,
        domains: ['demo.hollware.com'],
        placement: { region: 'azure:northcentralus' },
        env: {
          HOLLWARE_SITE: bindings.text('playground'),
          PAGE_SIZE: bindings.json(5),
          HOLLWARE: bindings.worker({ worker: 'hollware-demo', exportName: 'Hollware' }),
        },
      },
    }
  }
  return {
    worker: {
      name: 'hollware-worker-site',
      compatibilityDate: '2026-10-06',
      compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2'],
      entrypoint,
      env: {
        HOLLWARE_SITE: bindings.text('playground'),
        PAGE_SIZE: bindings.json(5),
        HOLLWARE: bindings.worker({ worker: 'hollware-playground', exportName: 'Hollware' }),
        PROBE: bindings.worker({ worker: 'hollware-worker-site', exportName: 'Probe' }),
      },
    },
  }
})
