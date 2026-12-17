---
'@hollware/server': patch
'@hollware/admin': patch
---

The first time a provider proves the address of an account, every way in made before is closed: its passkeys, its sessions, its personal tokens, the delegations it gave to agents and the apps it connected. It closes whole or not at all, so a sign-in that fails is safe to repeat. Whoever opened an invitation to another person's address keeps nothing of the account once that person signs in. The activity log says how many were closed; add your passkey again from your account.

Two uses of one refresh token at once keep the grant, as the minute of grace starts before the token is rotated, and no longer starts again each time the token comes back. The admin renews its token once for all the calls that need it, and signs out for good when a renewal fails meanwhile.

Anonymizing a former member also erases the preview links they made and their mark on the entries they had open, whose content stays, and writes D1 in one step: when it fails, the person stays in the list, so it can be asked again.
