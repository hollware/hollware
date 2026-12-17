---
'@hollware/server': patch
---

The Worker is 75 KiB lighter, gzipped, as it checks passkeys with the platform's own cryptography and no longer carries a parser of certificates it never asked for. The passkeys people have keep working. A passkey is now taken whatever its device attests, and refused when it is made or used inside the page of another origin.
