---
"@slimlib/store": patch
---

Avoid scheduling a disposed effect when its own cleanup or a child's cleanup writes to one of its dependencies.
