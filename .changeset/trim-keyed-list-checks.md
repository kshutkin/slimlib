---
"@slimlib/jsx": patch
---

Speed up `forEach` updates for empty lists, swaps and rotations by skipping redundant DOM checks while preserving cleanup when custom elements move rows.
