---
'@hollware/server': minor
---

The links of a page of a content version that is not the default stay in its version: `get_entry` points a link to the page of another version of the same content at the same page, by pageKey and locale, in the version read, in its `document` and `html`, keeping the query and the fragment, and leaves the link as it is where the version lacks the page. The Markdown stays as stored. The store gains `linkedPages`.
