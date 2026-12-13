---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
'@hollware/admin': minor
---

The receipt of an operation keeps who ran it and for whom. A client declares the run an operation is part of, the operation it came from and the person of the site it is for: over MCP in the `_meta` of the request (`com.hollware/run`, `com.hollware/parent`, `com.hollware/onBehalfOf`), over `/v1/ops` in the headers `Hollware-Run`, `Hollware-Parent-Operation` and `Hollware-On-Behalf-Of`, and over the `HollwareOps` binding as the options `run`, `parent` and `onBehalfOf`, which `createOpsClient` and `hollwareAgentClient` take as the third argument of `call`. A run is up to 128 letters, digits and `. _ : -`; a parent is the id of an operation of the same site; `onBehalfOf` is the id of a person who is a member of the site. Anything else is refused as `invalid_input`, and nothing is written. Hollware names the agent itself, from the principal: the agent of a grant, the token of a personal token, the app a person allowed, none for a person in the admin. `get_operation` and `list_operations` answer `run`, `parent`, `onBehalfOf` and `agent`, and `list_operations` filters by `run`. SiteStore migration 20 adds the four columns and an index to list a run. The Operations tab of the admin's Activity page shows the run, the agent and the person each operation was for.
