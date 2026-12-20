---
'@hollware/server': patch
---

Send again takes only an event that was abandoned or has a failed delivery, Webhooks and the history of agents no longer list the failure of a subscriber removed before its event reached the others, and a failure that another copy of the message delivered meanwhile asks for no retry.
