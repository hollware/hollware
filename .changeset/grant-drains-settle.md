---
'@hollware/server': patch
---

The cron lets an app of an anonymized member go only after it swept the app's tokens a second time, five minutes or more after the first sweep ended, timed by when that sweep ended and not by when its run began, and then found the app still gone; an app a renewal wrote back meanwhile is swept again from the start, even when the person came back and nothing looks for their apps any more. Migration `0073_grant_drains_second_sweep` starts again, from the beginning and once settled, a second sweep that 2.3.1 began without waiting.
