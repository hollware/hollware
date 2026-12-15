---
'@hollware/client': minor
'@hollware/nuxt': minor
'@hollware/astro': minor
'@hollware/react': minor
'@hollware/vue': minor
---

A site reads a menu. `HollwareReader.getMenu(site, name, { locale, contentVersion })` reads it over a binding or over HTTP from `/v1/site/menus/<name>`, in a preview too, and `createHollware(...).getMenu(name, options)` answers the `SiteMenu`, or `undefined` for a menu the site lacks. `@hollware/nuxt` serves it at `/_hollware/menu/:name` and through `useHollwareMenu(name, options)`, which tags the page with the tags of the menu; `@hollware/astro` reads it with `hollwareMenu(options, name, changeset)`, in the preview of a ChangeSet too; `@hollware/vue` has `useHollwareMenu`; each package exports `SiteMenu`, `SiteMenuItem` and `SiteMenuEntry`, and `@hollware/react` and `@hollware/vue` `MenuOptions`.
