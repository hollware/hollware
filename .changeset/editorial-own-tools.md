---
'@hollware/server': patch
---

On /mcp/editorial, search sends drafts to read_site and upload_asset sends a larger file over HTTP, as that profile lists neither list_entries nor request_upload; get_change says it answers the result get_changeset gives on /mcp.
