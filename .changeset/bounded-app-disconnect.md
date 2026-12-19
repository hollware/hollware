---
'@hollware/server': patch
---

Anonymizing a former member no longer disconnects their apps in the request: the anonymization records what is left to disconnect, unless the person is back in the site, and the cron disconnects it first on every run, in steps of at most 200 KV operations and 9 D1 queries. A step ends the apps of a page at once, right after it checks the person is still gone and records them, and then deletes their tokens, taking them up at the next run where KV paged them. A step that failed or met an app it cannot read yet runs again. A person who comes back ends what was left of their disconnecting, and their id is kept only until their apps are disconnected.
