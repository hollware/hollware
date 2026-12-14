---
'@hollware/client': minor
'@hollware/nuxt': minor
'@hollware/astro': minor
'@hollware/react': minor
'@hollware/vue': minor
---

Content versions in the client and the adapters. `createHollware` and the reader take `contentVersion` on `getEntry`, `listEntries`, `search`, `getNavigation`, `getTranslations` and `redirectFor`, over a service binding and over HTTP (`?contentVersion=`). An entry answers its `contentVersion`, and `getEntry` its `alternates`, the same page in the other public versions, and its `indexing`. `getPage` reads the entry in the version its path names, answers a temporary redirect with `permanent: false`, and a missing page with its `contentVersion` and `alternates`. `getContentVersions(collection)` lists the public versions of a collection and their aliases, from `describeSite`, for a version selector and an old-version banner. `@hollware/nuxt` passes `contentVersion` through its composables and routes, gives a page `alternates` and `indexing`, carries `contentVersion` and `alternates` in the data of a page's 404, and ends the list and group cache tags of a versioned collection with the version served; `useHollwareTranslations` takes its options before `{ lazy, server }`. `@hollware/astro` loaders take `contentVersion` and put `alternates` and `indexing` in `rendered.metadata`. `@hollware/vue` adds `useHollwareContentVersions`, and `@hollware/react` and `@hollware/vue` re-export `ContentVersions` and `ContentVersionAlternate`.
