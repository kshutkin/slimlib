---
"@slimlib/jsx": patch
---

Register `queryChildren` cleanup directly on the owner. Reuse the `queryChildrenRef` observer when switching roots and publish new matches without an intermediate empty list. Handle synchronous subscribers that mutate the root, change the ref or dispose its owner.
