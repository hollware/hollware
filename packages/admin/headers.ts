import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const HEADERS = `/admin/assets/*
  X-Content-Type-Options: nosniff
  Cross-Origin-Resource-Policy: same-origin
  Strict-Transport-Security: max-age=31536000
`

export function assetHeaders() {
  let file = ''
  return {
    name: 'hollware-asset-headers',
    configResolved(config: { readonly root: string; readonly build: { readonly outDir: string } }) {
      file = resolve(config.root, config.build.outDir, '..', '_headers')
    },
    closeBundle() {
      writeFileSync(file, HEADERS)
    },
  }
}
