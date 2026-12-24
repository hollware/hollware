import { fileURLToPath } from 'node:url'
import ui from '@nuxt/ui/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite-plus'
import { assetHeaders } from './headers.ts'
import { uiSources } from './ui-sources.ts'

export default defineConfig({
  root: fileURLToPath(new URL('./app', import.meta.url)),
  base: '/admin/',
  plugins: [
    vue(),
    ui({
      autoImport: false,
      colorMode: false,
      icon: { clientBundle: { scan: { globInclude: ['**/*.{vue,ts}'] } } },
      ui: {
        colors: { primary: 'carbon', secondary: 'flame', neutral: 'carbon' },
        input: { defaultVariants: { variant: 'subtle' } },
        textarea: { defaultVariants: { variant: 'subtle' } },
        select: { defaultVariants: { variant: 'subtle' } },
        selectMenu: { defaultVariants: { variant: 'subtle' } },
        inputMenu: { defaultVariants: { variant: 'subtle' } },
        inputNumber: { defaultVariants: { variant: 'subtle' } },
      },
    }),
    assetHeaders(),
    uiSources(fileURLToPath(new URL('./app/app.css', import.meta.url))),
  ],
  resolve: {
    alias: Object.fromEntries(
      ['@tiptap/markdown', '@tiptap/extension-collaboration', '@tiptap/y-tiptap'].map((name) => [
        name,
        fileURLToPath(new URL('app/unused/editor-extras.ts', import.meta.url)),
      ]),
    ),
  },
  build: {
    outDir: '../dist/client/admin',
    emptyOutDir: true,
  },
})
