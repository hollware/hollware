---
'hollware': patch
---

`hollware import` writes back into _export.json the revision each write made, the files it created included, so a directory exported once can be edited and imported again and again with no conflict against its own writes. With `--changeset` it records the revision in the ChangeSet: a second import into it writes on it, and one into the site is in conflict. A file in conflict keeps its entry; the file is replaced by a rename, and kept even when an import stops halfway. An edited file whose revision the site still holds is written at the version the site is at, so a publish since the export is no conflict. An export of another site, or Markdown with no _export.json, gets none.
