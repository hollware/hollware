---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

The admin shows a ChangeSet whole: what each entry changes with its diff and verdict, its generation and base, its review and approval, and only the actions its state and the person allow, saying why a button is off; it asks for a review, approves, sends back, puts it live now or at a time, cancels the time, and goes back to a release after naming what the releases it undoes changed. Each change of `get_release` gives its last known `path` and the `entry` it is now (collection, locale, slugs and title), so a release names pages, not ids. `/v1/admin/me` says whether the person signed in with a passkey.
