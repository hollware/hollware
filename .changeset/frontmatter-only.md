---
'@hollware/core': patch
'@hollware/server': patch
---

End a file that has frontmatter and no body at its closing fence, instead of after two blank lines. Such a file is stored in the new form the next time it is written. A change of one section no longer counts an empty text above the first heading as a section, so `insert_section` starts the body of such a file, `update_section` clears the text above the first heading with or without frontmatter, and a revision stored with its first heading right after the frontmatter takes every change of one section. Clearing that text keeps the ids of the sections after it, and also its own when frontmatter remains above them.
