---
'@hollware/server': patch
---

Anonymizing a former member no longer disconnects their apps in the request: the anonymization records what is left to disconnect, unless the person is back in the site, and the cron disconnects it first on every run, in steps of at most 200 KV operations and 9 D1 queries. A step first records the apps of a page to disconnect, while the person is still gone, and the next steps end each recorded app and delete its tokens, from where KV paged them, then read them all once more from the start before letting the app go. A person who comes back stops the search for more apps, never the disconnecting of those already recorded. Every write of a step holds only while what it read is unchanged, so two runs at once lose nothing, and a step that failed or met an app it cannot read yet runs again. Their id is kept only until their apps are disconnected.
