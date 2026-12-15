---
'@hollware/admin': minor
---

The admin edits the menus of a site at Settings › Menus: a person picks a menu or names a new one, adds, removes, moves, indents and outdents its items with the items below them, labels each in every locale of the site, the default one marked when it lacks a label, and links each to an entry found by search, a path, a URL, or nothing for a heading. Save to ChangeSet sets it with `set_menu`, at the revision `get_menu` gave, in an open ChangeSet or a new one; Delete calls `delete_menu`. The page of a ChangeSet lists the menus it creates, changes or deletes, marks those the site changed since, and links each to its editor in that ChangeSet; a ChangeSet that only changes menus can be sent for review.
