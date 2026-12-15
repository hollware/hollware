---
'@hollware/core': minor
'@hollware/server': minor
---

A receipt names the model its client claimed, in `_meta['com.hollware/model']` over MCP, the `hollware-model` header over HTTP or `model` of HollwareOps, as `{ type: 'model', name, version, issuer }` with the token, app or agent grant that asserted it: a claim, never authority. `get_operation` and `list_operations` answer `claims`, `inputDigest` and `resultDigest`, SHA-256 digests of canonical JSON prefixed `v1:`; the input digest leaves out the fields a spec names `secrets`. A key another principal used answers `conflict` instead of replaying their receipt.
