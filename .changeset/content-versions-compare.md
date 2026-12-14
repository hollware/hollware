---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

`compare_content_versions` compares two versions of a collection, by key or alias, page by page, joined by pageKey and locale: `onlyIn` lists the pages one of them lacks, `changed` the pages whose sections or fields differ, each section `added`, `removed`, `changed` or `moved` and each field that differs, and `identical` the pages the same in both, where a fix of one applies to the other as is. `view` compares what each publishes or the latest revision of each entry, `locale` and `only` narrow it, and `nextCursor` pages it by pageKey. The admin's versions of a collection compare two of them and link each page to its entry in its version, which the entry page opens with `?contentVersion=`.
