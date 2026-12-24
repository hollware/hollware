---
'@hollware/core': patch
---

The Markdown parser is built from `comark/core` and splits the frontmatter itself with js-yaml's JSON schema, as Comark did, so a Worker no longer carries Comark's streaming auto-close, its HTML plugin and its frontmatter plugin (about 7 KiB gzipped). A file that opens with three dashes and never closes them is all body, and a second YAML document in the frontmatter is refused, as before.
