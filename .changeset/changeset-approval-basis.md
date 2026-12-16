---
'@hollware/server': patch
---

The approval of a ChangeSet is written only at the definition it was judged against: a structure edit in between answers `conflict`, and the review keeps waiting. The approval judges again the published layouts the ChangeSet would break, and is blocked when a structure edit since the review leaves one of its recipes binding a field the collection lost.
