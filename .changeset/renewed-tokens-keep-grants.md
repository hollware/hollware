---
'@hollware/server': patch
'@hollware/admin': patch
---

Two uses of one refresh token at once keep the grant, as the minute of grace starts before the token is rotated, and no longer starts again each time the token comes back. The admin renews its token once for all the calls that need it. Once the person signs out or switches site it sends nothing more and goes only there, whatever sign-in or renewal was under way.

Anonymizing a former member also erases the preview links they made and their mark on the entries they had open, whose content stays, and writes D1 in one step: when it fails, the person stays in the list, so it can be asked again.
