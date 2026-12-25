---
'@hollware/core': patch
'@hollware/server': patch
---

`create_site` makes the store of the new site right after it answers, in the region of the database, and no longer leaves it to the first request. Opening the store of a site waits at most two seconds for the region of its database. Without it, stores open without the region for thirty seconds, and the Worker logs `store_unplaced` once for each site. That line needs no action for a site that already had its store. A new site it names may be far from the database for good: it works, only slower, and while it is empty you can make it again under another key. The Worker loads 0.9 KiB less at startup, as the text that explains an invalid field or prop loads with the first write that has one.
