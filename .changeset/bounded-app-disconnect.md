---
'@hollware/server': patch
---

Anonymizing a former member records the apps left to disconnect with the anonymization and disconnects them in bounded steps: the answer says `appsLeft` while some remain, and the person stays among the former members until none do, so a step that fails can be repeated.
