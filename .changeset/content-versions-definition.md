---
'@hollware/core': minor
'@hollware/server': minor
---

A site's definition may declare `contentVersions`: for each family of collections, its versions keyed by their internal collection (`docs`, `docs@2`, …), with a key, labels, an order, a maintenance, a visibility, an indexing and a state, the aliases that point to them (`stable` is required), and `urlStrategy`, `clean` by default. A route of a version holds `:contentVersion` once as a whole segment: the default version is served at the route without it and the others at the route with their key, or every version with its key under `prefixed`. `resolveConfig` checks it all, with a fix for each problem, and resolves each collection's `edition` and `alternateRoutes`, the site's `families`, the effective indexing of each version and the references of a version to its own family. Routes are matched most literal prefix first, so `/docs/2.x/a` reaches the 2.x version before a nested clean route.
