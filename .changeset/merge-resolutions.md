---
'@hollware/core': minor
---

`mergeEntry` takes `resolutions`, each settling one unit whatever the merge says of it: a field or a section taken from `ours` or `theirs`, given a value or Markdown (`null` deletes a section, `undefined` leaves a field out), and the order or the place taken from one side. A conflict a resolution settles is no longer named. `MergeConflict` gains `dependency`: a link or a reference of the merged entry to an entry that what the site publishes moved or took off the site, by the section or field that holds it.
