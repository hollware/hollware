---
'@hollware/admin': minor
---

The admin settles a stale entry of a ChangeSet part by part: each field, section, order, place or link shows what the site published when the ChangeSet took it, what the ChangeSet has and what the site has now, with the diff of each side for a section; the person keeps either side or writes the value or the Markdown, and `resolve_item` runs at the generation read, saying so when parts are left or the ChangeSet changed meanwhile. "Bring it up to date" rebases the ChangeSet and says how many entries are left to settle. Once a ChangeSet changed after its approval, its page counts the entries as approved, changed and added, shows only those that changed unless asked, and the diff of each from what was approved.
