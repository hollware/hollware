---
'@hollware/admin': patch
---

A menu, recipe or block type is read between two reads of its ChangeSet and read again while another write moves it, then told as an error to try again; a ChangeSet that is no longer open is told the same way, and a stale one shows its warning above the definition, which stays on the page to read.
