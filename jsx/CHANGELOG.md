Changelog

## 0.6.0

### Minor Changes

- 5e29f0c: bump because of too many optimizations

### Patch Changes

- 5e29f0c: Speed up reactive property updates by reusing setter decisions until the element's prototype changes. Avoid empty setter caches and ignore setters on `Object.prototype` when resolving plain props.
- 5e29f0c: Dispose partially built `forEach` rows immediately when the row body throws, releasing their effects, listeners and refs.
- 5e29f0c: Simplify text node reuse for reactive children by checking for strings, numbers and bigints directly.
- 5e29f0c: Fix a crash when JavaScript callers omit props or pass `undefined` to `createElement`. Avoid reading the `is` prop twice when creating SVG elements.
- 5e29f0c: Reuse keyed rows more efficiently during list updates and reduce DOM moves for swaps and rotations. Cache setter decisions by prototype so customized built-ins and native elements with the same tag name handle props independently. Initialize `queryChildren` directly from its first query.
- 5e29f0c: Register `queryChildren` cleanup directly on the owner. Reuse the `queryChildrenRef` observer when switching roots and publish new matches without an intermediate empty list. Handle synchronous subscribers that mutate the root, change the ref or dispose its owner.
- 5e29f0c: Skip key lookups for unchanged `forEach` rows. The key function must return the same key for the same item and index. Replace the item object when changing a field used by the key.
- 5e29f0c: Speed up `forEach` updates for empty lists, swaps and rotations by skipping redundant DOM checks while preserving cleanup when custom elements move rows.
- Updated dependencies [5e29f0c]
- Updated dependencies [5e29f0c]
- Updated dependencies [5e29f0c]
- Updated dependencies [5e29f0c]
- Updated dependencies [5e29f0c]
- Updated dependencies [5e29f0c]
- Updated dependencies [5e29f0c]
- Updated dependencies [5e29f0c]
  - @slimlib/store@2.4.0

## 0.5.2

### Patch Changes

- 0dc6d10: Reuse evaluation and cleanup callbacks for reactive function children to reduce allocations on updates, including text bindings.
- Updated dependencies [a3c7fdf]
- Updated dependencies [913fa9e]
- Updated dependencies [0dc6d10]
- Updated dependencies [8670204]
  - @slimlib/store@2.3.0

## 0.5.1

### Patch Changes

- c9c7e9a: Dispose effects, event listeners, and refs created by nested function children when their subtree is replaced.

## 0.5.0

### Minor Changes

- 64691a9: Add queryChildren and queryChildrenRef helpers for reactive selector-based child queries.

### Patch Changes

- Updated dependencies [671ac02]
  - @slimlib/store@2.2.1

## 0.4.0

### Minor Changes

- 749efeb: added RootProvider, which provides a context value only when no ancestor scope already provides it; the factory runs lazily and at most once, only when this provider actually becomes the root for the context

## 0.3.0

### Minor Changes

- ddddcdb: added context API

### Patch Changes

- Updated dependencies [ddddcdb]
  - @slimlib/store@2.2.0

## 0.2.0

### Minor Changes

- 36b514a: added render DOM cleanup

## 0.1.2

### Patch Changes

- 354aaff: fix: guards against detached DOM
- 0653884: fix: working with detached elements

## 0.1.1

### Patch Changes

- 27b30e2: fix: mounting and updating functional components

## 0.1.0

### Minor Changes

- 342b5ee: initial release

### Patch Changes

- Updated dependencies [342b5ee]
  - @slimlib/store@2.1.0
