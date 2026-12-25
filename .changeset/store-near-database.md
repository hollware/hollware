---
'@hollware/server': patch
---

The store of a new site is made in the region of the D1 database. Cloudflare makes a Durable Object near its first caller and never moves it, and the first to reach a new site is often the cron, which runs anywhere: a site could keep its content on another continent than its database, and every read and write crossed both distances. Hollware asks D1 where its primary runs, once in each isolate, and names that region whenever it opens a store. While D1 does not answer, a store opens with no region named, so an existing site keeps working. There is nothing to configure. A store that exists stays where it is.
