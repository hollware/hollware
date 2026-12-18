---
'@hollware/server': patch
---

Anonymizing a former member no longer disconnects their apps in the request: the anonymization records what is left to disconnect, and the cron disconnects it a bounded step a minute, a failed step again at the next minute. It leaves the apps alone when the person came back or was anonymized again meanwhile, and keeps the person's id only until their apps are disconnected.
