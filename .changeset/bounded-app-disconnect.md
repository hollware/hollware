---
'@hollware/server': patch
---

Anonymizing a former member no longer disconnects their apps in the request: the anonymization records what is left to disconnect, unless the person is back in the site, and the cron disconnects it on every other minute, the one it keeps the activity log on the next, in steps of at most 200 KV operations and 9 D1 queries, an app with all its tokens. A step that runs out of operations takes the tokens up at the next minute where KV paged them, and a step that failed or met an app it cannot read yet runs again. A person who comes back ends what was left of their disconnecting, and their id is kept only until their apps are disconnected.
