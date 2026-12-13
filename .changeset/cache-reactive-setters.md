---
"@slimlib/jsx": patch
---

Speed up reactive property updates by reusing setter decisions until the element's prototype changes. Avoid empty setter caches and ignore setters on `Object.prototype` when resolving plain props.
