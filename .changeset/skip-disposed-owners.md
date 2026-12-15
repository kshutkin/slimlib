---
"@slimlib/store": patch
---

Skip eager and deferred effects created under a disposed owner. Child scopes of a disposed parent now start closed and skip their callbacks.
