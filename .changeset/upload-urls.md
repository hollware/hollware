---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

An agent uploads a file larger than a tool call carries in two steps: `request_upload` answers one URL per part, valid for 60 minutes and shown once, the agent PUTs each part to its URL with no Authorization header, and `complete_upload` makes the asset. With `sha256`, a file the site has answers `exists`, and a file that is not that hash is refused and nothing is kept. The admin uploads through the same operations.
