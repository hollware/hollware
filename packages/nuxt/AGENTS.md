# @hollware/nuxt

The Nuxt module of Hollware. Boundary rules for this package:

- Reads only: it reaches Hollware through `@hollware/client` (`HollwareReader`), never MCP.
- A token never reaches the browser: pages read through the module's `/_hollware/` server
  routes, and the token lives in server-only runtime config.
- The link `?hollware-preview=hw_pvt_…` opens once (`src/runtime/server/preview-exchange.ts`, with
  `changesetPreviewResponse` of `@hollware/client`): a POST from the same origin redeems it for a
  session in a cookie. A request with the session reads through the preview binding, or over HTTP
  with `url` and `token` (`src/runtime/server/changeset.ts`), and nothing may keep what it answers:
  no cache tag, `private, no-store`, and Nitro's cache (`cache: <seconds>`) varies on a header that
  only `src/runtime/server/preview.ts` sets, fresh for each preview. A refused session clears the
  cookie.
- With `hollware-embed=1`, the admin's live preview in a frame, the session is in the page's URL
  alone: the payload never holds it, and the answer is `private, no-store`, `Referrer-Policy:
  no-referrer`, no cache tag, no `X-Frame-Options`, and `frame-ancestors` of the origin of
  `hollware.url` when it is set; over a binding alone the site adds it.
- A page gets an entry trimmed to what readers see (`forPage`, or the `PageEntry` of
  `createHollware` for one entry): no verdict, revision or publication record goes into the payload.
- The runtime (`src/runtime`) is built file by file (`unbundle`), because Nuxt adds each file to
  the app it builds.
- `examples/nuxt-blog` is its proof: `apps/playground/test/harness/nuxt-site.test.ts` builds it
  and reads the playground over the service binding.
- A part of an entry is read, never cut here: `sections` asks Hollware for the document of those
  sections, and the component renders what comes; the outline is the client's `sections`.
