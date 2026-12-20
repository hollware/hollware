---
'@hollware/server': patch
'@hollware/admin': patch
---

A refresh token known to be current whose renewal cannot be marked, after two tries, is kept and not renewed: the token endpoint answers 503 `temporarily_unavailable` with `retry-after: 5`, well inside the minute of grace, and the next try renews it, instead of renewing a token whose retry would then disconnect the app. When another renewal rotated and marked it meanwhile, it renews as that renewal's retry. A token read before KV shows it is still renewed, and the mark that cannot be written after is logged as `rotation_unrecorded`. On that answer, and on any other 5xx, the admin waits as long as it is told, up to 30 seconds, and tries once more; if that fails too it keeps its sign-in and renews at the next call, instead of sending the person to sign in, and a page it cannot open says why. The one-time code of a sign-in is sent once.
