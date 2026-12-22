---
'@hollware/core': patch
---

The Worker uploads about 2 KiB less: core names what it uses of js-yaml, comark and `@cfworker/json-schema` where it loads them on the first write, so the build leaves out the rest of js-yaml's API.
