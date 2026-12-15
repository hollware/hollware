---
'hollware': patch
'@hollware/core': patch
---

`hollware backup get` and `hollware export` keep the alt of each locale of an image in `_assets/assets.json`, and `hollware import` gives them back with `update_asset`; a directory written before keeps restoring with the one alt of each image. `@hollware/core` exports the spec of `update_asset`.
