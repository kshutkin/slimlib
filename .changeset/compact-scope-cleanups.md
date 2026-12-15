---
"@slimlib/store": patch
---

Store a single scope cleanup directly and allocate an array only for multiple callbacks. Release drained cleanup lists so live bindings can return to an empty state.
