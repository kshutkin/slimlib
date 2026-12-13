---
"@slimlib/jsx": patch
---

Fix a crash when JavaScript callers omit props or pass `undefined` to `createElement`. Avoid reading the `is` prop twice when creating SVG elements.
