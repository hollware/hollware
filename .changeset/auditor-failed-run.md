---
'@hollware/agents': patch
---

The auditor writes no report after a run that failed. A report Hollware did not save is neither posted to the webhook nor taken for written: the next run tries again. A webhook that fails is logged, and the report it was for is not written twice.
