---
'@hollware/core': patch
---

The canonical Markdown quotes an empty string of the frontmatter (`subtitle: ''`) instead of leaving the value out (`subtitle:`), which a reader with YAML's core schema takes for `null`. A stored revision with an empty string is written with the quotes on its next formatting.
