---
'@hollware/core': patch
---

Inline code that holds a backtick in hundreds of thousands of runs is written as Markdown instead of failing with a RangeError, so the admin's editor keeps the edit.
