---
'@hollware/server': patch
---

Each event holds one state of dispatch, `pending`, `queued`, `delivered` or `abandoned` (SiteStore migration 43, `outbox.state`, read from the columns an event had), and every change of it is one write that holds only from the states it leaves and at the event's generation. An event is delivered only while no dead letter gave up on it, and abandoned only while it is not delivered. An event whose attempts all failed before one was recorded is abandoned by its dead letter, listed among the failed deliveries and sent again from there, as is one delivered while it was abandoned.
