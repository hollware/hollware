---
'hollware': patch
---

Refuse an import, before it writes anything, when two of its files claim the same translation group in one locale, instead of saving the first and failing on the second. The group is read from the YAML as the server reads it: a number, `null` or a list claims none, and a comment after it changes nothing.
