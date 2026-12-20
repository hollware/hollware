---
'@hollware/server': patch
---

The cron disconnects apps one run at a time: a run holds the work for five minutes, in `_hollware_meta`, a run that starts meanwhile does nothing, and a run touches no more apps once four minutes have passed or another run took its hold. A step sweeps the tokens of at most three apps, then reads a page of the apps of one cleanup, within 200 KV operations and 9 D1 queries. An app KV lists but cannot read yet no longer stops the page: the apps read on it are recorded, and the page is read again at the next step.
