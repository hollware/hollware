---
'@hollware/server': patch
---

The cron lets an app of an anonymized member go only after it swept the app's tokens a second time, five minutes or more after the first sweep ended, timed by when that sweep ended and not by when its run began, and then found the app still gone; an app a renewal wrote back meanwhile is swept again from the start, even when the person came back and nothing looks for their apps any more. An app that 2.3.1 swept once, or began to sweep a second time without waiting, waits five minutes again from the first run of this version, and its second sweep starts from the beginning. A run writes where it got to on an app back even when a run of 2.3.1, still running during the upgrade, let that app go meanwhile.
