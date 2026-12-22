# apps/playground

The playground runs locally and in the tests; `env.demo` and `env.staging` of `wrangler.jsonc` are
the deployments `scripts/deploy.ts` builds with `CLOUDFLARE_ENV`.

- Bindings do not inherit into an environment: a binding added at the top is named again in
  `env.demo` and `env.staging`.
- A Vectorize index serves one embedding model: another `HOLLWARE_EMBEDDING_MODEL` is another index,
  named after the model.
- The agents of `examples/agents-worker` have no cron trigger: Hollware's own cron wakes them
  through the `AGENTS` binding (the free plan has five cron triggers for the account).
- The demo's blog is `examples/nuxt-blog` (`env.demo`), deployed under the Worker name of
  `examples/worker-site`, which holds demo.hollware.com: going back is a deploy of that example.

## Built Workers

- `playground:workerd` uses the Vitest plugin. `playground:harness` uses Wrangler's
  `createTestHarness` from Node against the build. Its global setup builds the Workers.
- Use `createPlaygroundHarness()` in `test/harness/workers.ts`. The primary Worker expects
  `http://localhost` as both Host origin and public URL. The harness uses HTTP and OAuth
  accepts it only on loopback. Use `server.fetch` for Hollware and `siteFetch` for the site.
  A direct Worker fetch substitutes the harness host.
- Every harness fetch tees its answer on arrival and cancels it once collected unread: Miniflare
  re-wraps the body of undici's fetch, whose finalizer would cancel it before the read
  (`test/harness/held-bodies.test.ts`). Keep the Response, not only its body, until it is read.
- Write content through `agentWith` and MCP. Owner and invitation fixtures in
  `test/harness/support.ts` and `test/harness/identity.test.ts` write directly to D1.
- The playground and example site each bind their `Probe` entrypoint as `PROBE` for the
  Node globals check. Keep it off the public gateway.
