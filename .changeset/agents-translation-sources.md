---
'@hollware/agents': minor
---

The translator translates a missing locale from the published entry of the first locale it falls back to (its `localeFallbacks`, then the default locale, then any locale) and records that revision as the source of the draft. `refreshOutdated` brings each translation its source left behind up to date: it reads what changed with `compare_translation`, has the model translate only those sections and fields, saves the translation as made from what the source publishes, and asks a person to review it; it never publishes. The translator role of the Worker refreshes outdated translations with what is left of its `limit` after the missing ones.
