# apps/playground

The playground runs locally and in the tests; the modes `demo` and `staging` of `cloudflare.config.ts`
are the deployments `scripts/deploy.ts` builds with `vp build --mode` and uploads with `cf deploy`.

- Each mode returns its whole Worker: a binding added to the default one is named again in `demo`
  and `staging`.
- A Vectorize index serves one embedding model: another `HOLLWARE_EMBEDDING_MODEL` is another index,
  named after the model.
- The agents of `examples/agents-worker` have no cron trigger: Hollware's own cron wakes them
  through the `AGENTS` binding (the free plan has five cron triggers for the account).
- The demo's blog is `examples/nuxt-blog` (`env.demo`), deployed under the Worker name of
  `examples/worker-site`, which holds demo.hollware.com: going back is a deploy of that example.

## Built Workers

- `playground:workerd` uses the Vitest plugin. `playground:harness` uses Wrangler's
  `createTestHarness` from Node against the build. Its global setup builds the Workers and writes
  each one's Wrangler config from its Build Output (`scripts/build-output.ts`).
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
