---
'@hollware/server': patch
---

The audit of an address proof says that the delegations of the person were ended (`delegations: 'ended'`) instead of counting them in `tokens`, which now counts only the personal tokens the proof closed: a callback could not know how many another callback had ended.
