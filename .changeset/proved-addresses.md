---
'@hollware/core': patch
'@hollware/server': patch
'@hollware/admin': patch
---

The first time a provider proves the address of an account, every way in made before is closed in one step: its passkeys, its sessions, its personal tokens, the delegations it gave to agents and the apps it connected, which are refused from then on even if their records outlive it: they cannot refresh. What was scheduled before does not run, not even when the same app connects again or the same person signs in: schedule it again. Whoever opened an invitation to another person's address keeps nothing of the account once that person signs in. Its read tokens stay, as a site may read with them: revoke in the admin those you do not know. The account of the provider is linked in that same step, so nobody is left with no way in, and the activity log says in a line of its own how many passkeys, sessions and tokens were closed; add your passkey again from your account. Signing out everywhere ends the sessions of the admin that are open, however many grants are on record.
