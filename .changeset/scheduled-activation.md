---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

`activate_changeset` takes `publishAt`: an approved ChangeSet is checked and planned now and put live at its time, in the name of the person with a passkey who scheduled it, and answers `scheduled` with its job. Scheduling again moves the time, `publishAt: null` cancels it (`cancelled`), and a time that has passed activates now. The job waits in the site's store (`activation_jobs`, migration 0058): the site's object runs it with its alarm, and the cron runs any due job the alarm missed, for a site in D1 too; both write it through the guarded batch of an activation, so it goes live once, and a job whose ChangeSet or site moved before its time ends failed with why. `get_changeset` gives the `scheduled` activation, and the cron audits each run as `schedule.activate`. Anonymizing a person cancels the activations they scheduled.
