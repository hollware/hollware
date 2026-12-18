---
'@hollware/server': patch
---

Anonymizing a former member no longer disconnects their apps in the request: the anonymization records what is left to disconnect, and the cron disconnects it in steps of at most 200 operations a minute, an app with all its tokens, a step that failed or met an app it cannot read yet again at the next minute. A person who comes back ends what was left of their disconnecting, and their id is kept only until their apps are disconnected.
