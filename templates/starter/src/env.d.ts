declare namespace Cloudflare {
  interface Env {
    SITES: DurableObjectNamespace<import('./worker.ts').SiteStore>
  }
}
