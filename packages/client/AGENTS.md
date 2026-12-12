# @hollware/client

The typed Hollware client. Boundary rules for this package:

- One typed interface over two transports, a service binding and HTTP: the caller picks a
  transport, never a different API.
- Never read `process.env`: the binding, or the URL and token, arrive as arguments.
- A preview link carries a ticket that opens once, by POST, for a session bound to the site and its
  origin (`changesetPreviewResponse`): the session lives in an `HttpOnly` cookie, or, in the
  admin's frame (`hollware-embed=1`), in that page's URL alone. The `303` adds `hollware-view`, a
  new nonce each time, so no cache in front of the site holds the previewed URL. Every page of a preview is
  `private, no-store` with no referrer. `@hollware/nuxt`, `@hollware/astro` and the React Router
  example only wire these pure parts to their requests.
- `@hollware/client/webhooks` imports only `@hollware/core/webhooks`: a site whose zod is another
  major (Nuxt Content's zod 3) checks deliveries through it (`tests/webhooks-entry.test.ts`).
