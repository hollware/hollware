---
'@hollware/core': patch
'@hollware/server': patch
---

`get_operation` gives the answer of a change to who ran it, to an owner and to who holds the scopes it needs; to others it says who ran what and when, with `withheld` in place of the answer. The answer of `revoke_grant` is only for who ran it and an owner, as `list_grants` is.

A preview reads the translation group of each entry from the revision it shows: an entry the preview does not name keeps the group it publishes, whatever its draft says, in its own answer, in `getTranslations`, in menus and in locale fallbacks. In a ChangeSet, a group it changes or clears counts for its checks too.
