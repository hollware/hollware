---
'@hollware/agents': patch
---

The auditor writes no report after a run that failed, and tries a report that failed again on its next run, where it wrote an empty one or waited for the next week.
