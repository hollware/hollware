import { defineNitroPlugin } from 'nitropack/runtime'
import { changesetPreviewOf } from './changeset.ts'
import { edgeHeaders, tagsOf } from '../tags.ts'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('beforeResponse', (event) => {
    if (changesetPreviewOf(event) !== undefined) return
    const headers = edgeHeaders(tagsOf(event), event.node.res.statusCode, event.method)
    for (const [name, value] of Object.entries(headers ?? {})) event.node.res.setHeader(name, value)
  })
})
