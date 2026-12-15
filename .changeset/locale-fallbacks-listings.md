---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
---

Listings fall back as `get_entry` does. `list_entries` reads one page over the locale and those of its `localeFallbacks`, one query per locale: an entry of a fallback is left out when an earlier locale has its translation (its translation group, or its path in a collection without groups), and the answer names the `locales` it listed; `where`, `orderBy` and the cursor work over all of them. `search` keeps, of an entry and its translations, the one of the earliest locale, by its words and by meaning. `getNavigation` arranges them alike, each entry of a fallback with its `locale` and the path of the locale asked for. Each takes `fallback`: on for sites, off over MCP unless an agent asks.
