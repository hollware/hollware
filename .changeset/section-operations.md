---
'@hollware/core': minor
'@hollware/server': minor
---

`update_section`, `insert_section`, `move_section` and `delete_section` change one section of the body of an entry, and `update_fields` some fields of its frontmatter, each with the hash of the part as it was read: the change goes through while that part is unchanged, whatever else changed meanwhile, and an answer of conflict lists in `stale` the parts that changed. `get_entry` gives the id, heading, level and hash of each section, the hash of each field and the version of the schema, and `withFrontmatter` writes a file with other fields.
