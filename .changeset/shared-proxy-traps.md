---
"@slimlib/store": minor
---

Share proxy trap methods across state instances to reduce allocation and retained memory. Keep nested proxy identity scoped to each state root and cache method wrappers per proxy.
