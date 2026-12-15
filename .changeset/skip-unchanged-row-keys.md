---
"@slimlib/jsx": patch
---

Skip key lookups for unchanged `forEach` rows. The key function must return the same key for the same item and index. Replace the item object when changing a field used by the key.
