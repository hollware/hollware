import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './workers/app.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'hollware-react-router-blog',
    compatibilityDate: '2026-10-06',
    compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2'],
    entrypoint,
    env: {
      HOLLWARE: bindings.worker({ worker: 'hollware-playground', exportName: 'Hollware' }),
      HOLLWARE_PREVIEW: bindings.worker({
        worker: 'hollware-playground',
        exportName: 'HollwarePreview',
      }),
    },
  },
})
