---
'@hollware/core': patch
'@hollware/server': patch
---

End a file that has frontmatter and no body at its closing fence, instead of after two blank lines. Such a file is stored in the new form the next time it is written. `insert_section` still starts the body of such a file, and clearing the text above the first heading with `update_section` keeps the sections after it.
