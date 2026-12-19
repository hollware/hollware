---
'@hollware/server': patch
---

The check of what unpublishing a page breaks finds the links to it by an old path that redirects to it, and to a singleton's fixed path written without its last slash. An error-level internal-links contract blocks the unpublishing; a warning-level one asks for its acknowledgement.
