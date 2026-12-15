---
'@hollware/core': minor
'@hollware/server': minor
---

`images-have-alt` names an image used with no alt in the locale of its entry: in a locale other than the default, a use in the body, a frontmatter `{ src, alt }` or an `asset:` field that gives no alt of its own, of an image with no alt in that locale, is a warning with the code `images-have-alt.locale`, its asset and locale, and the fix of giving it its own alt or setting the alt of that locale with `update_asset`. `assetAltViolations` of `@hollware/core` finds them.
