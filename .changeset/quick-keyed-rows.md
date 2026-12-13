---
"@slimlib/jsx": patch
---

Reuse keyed rows more efficiently during list updates and reduce DOM moves for swaps and rotations. Cache setter decisions by prototype so customized built-ins and native elements with the same tag name handle props independently. Initialize `queryChildren` directly from its first query.
