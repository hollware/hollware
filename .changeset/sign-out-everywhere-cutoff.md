---
'@hollware/server': patch
'@hollware/admin': patch
---

Signing out everywhere ends earlier admin sessions and stops their renewals and scheduled writes. Other connected apps stay signed in. Hollware records admin clients in D1 and clears closed grants in bounded background batches.
