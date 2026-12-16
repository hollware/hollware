---
'@hollware/server': patch
---

A layout or recipe that the live site already holds broken no longer blocks other changes. `set_layout`, `set_recipe`, a change to the structure, the review of a ChangeSet and its activation are refused only for a problem or a broken entry they add: an entry is broken for a recipe, a field and the collection of its version, and those it already had are answered as `layoutWarnings`, at most 20.
