---
"@slimlib/store": patch
---

Prevent an effect from subscribing to new dependencies after it stops during its callback. Run any cleanup returned after disposal immediately and exactly once.
