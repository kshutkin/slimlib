---
"@slimlib/store": patch
---

Speed up disposal of scopes with multiple cleanups by dropping the list's reference to the callbacks before running them and skipping array truncation.
