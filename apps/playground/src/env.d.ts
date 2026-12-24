declare namespace Cloudflare {
  interface Env {
    SITES: DurableObjectNamespace<import('./index.ts').SiteStore>
  }
}
