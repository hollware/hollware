export { SiteStore } from '../src/site/object.ts'

export default {
  fetch() {
    return new Response('Not Found', { status: 404 })
  },
} satisfies ExportedHandler<Env>
