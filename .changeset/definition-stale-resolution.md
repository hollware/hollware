---
'@hollware/server': patch
---

`set_block_type`, `set_recipe` and `set_layout` at the revision that is live, on a change of a ChangeSet that went stale, make the change again over what is live: it takes the live value as its base, even when it writes the same value as live, so the ChangeSet is no more stale and its review can be requested again. A grant for the review of a ChangeSet whose definition went stale is refused with `conflict` and that resolution.
