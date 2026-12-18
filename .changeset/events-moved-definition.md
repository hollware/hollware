---
'@hollware/server': patch
---

Event delivery stops at the first event of a batch whose site changed its definition since the batch began, and delivers the rest later.
