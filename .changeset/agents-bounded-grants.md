---
'@hollware/agents': patch
---

The translator and the weekly auditor run with a credential bound to some collections or paths. The translator drafts into no locale it cannot list, and passes over an entry whose source, comparison or draft Hollware refuses. The auditor keeps what it found apart for each site and credential, drops a finding it can no longer read, and its report says what it could not check (the statistics of the site, a collection it cannot list) rather than "Nothing". Any other refusal of Hollware fails with its code and message, where it failed as an answer it could not read. The README says which roles need the whole site.
