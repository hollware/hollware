---
'@hollware/agents': patch
---

`audit`, `auditStep` and `writeReport` keep the memory of each credential apart when called directly with a client of `mcpHollware` or `grantHollware`, so a report never holds what another credential read.
