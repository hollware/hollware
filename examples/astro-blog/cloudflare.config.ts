import { bindings, defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'hollware-astro-blog',
    compatibilityDate: '2026-10-06',
    compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2'],
    env: {
      HOLLWARE: bindings.worker({ worker: 'hollware-playground', exportName: 'Hollware' }),
      HOLLWARE_PREVIEW: bindings.worker({
        worker: 'hollware-playground',
        exportName: 'HollwarePreview',
      }),
    },
  },
})
