---
'@hollware/server': patch
---

The activity log records a refused change of the admin with the code its answer carries, a refusal of its input included, where it wrote `internal` for any status but 403, 404, 409 and 503 and left a 400 out.
