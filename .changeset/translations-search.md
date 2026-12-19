---
'@hollware/server': patch
'hollware': patch
---

`hollware import` refuses, before it writes anything, two files it would write that claim in one collection and locale the translation group another entry publishes, as a dry run does, instead of saving the first and failing on the second. A file it does not write claims nothing: one whose `_export.json` record of this site shows it unchanged, or whose entry is gone from the site since the export.

A translation that names only the locale of its source records the source that still goes live once the write is saved: a source scheduled with the translation itself is no longer chosen outside a ChangeSet either. A revision named on purpose is taken when it is of that source, or of the one before the write.

A write that keeps its translation's source fails when the read of that source fails, instead of answering unchanged by a source it chose without the write.

`get_translations` lists a translation that waits for its time in the group it goes live in, with whether it is outdated, and the preview of one entry lists that entry by the group of the revision it shows, even when the entry reserves no group.

A published read over RPC answers unavailable, cached or not, when the Worker took a newer definition of the site, or stopped serving it, while the read was answered.

Semantic search asks Vectorize for 50 pieces with one filter too, and asks again without the entries it found, at most once for each entry asked for and in halves of a filter the entries to leave out do not fit in, while a full answer may have left out a nearer entry, so the pieces of one page no longer hide the next page. Leaving entries out filters on the `entry` metadata: create a metadata index on `entry` in the Vectorize index. The larger first answer takes effect at once; a vector written before that index is left out of the next answers only once its entry is embedded again.
