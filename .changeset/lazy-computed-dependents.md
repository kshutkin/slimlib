---
'@slimlib/store': patch
---

Reduce memory use by sharing an empty dependents set across effects and computeds. A computed gets its own set when its first live consumer subscribes.
