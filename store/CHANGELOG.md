Changelog

## 2.4.0

### Minor Changes

- 5e29f0c: Share proxy trap methods across state instances to reduce allocation and retained memory. Keep nested proxy identity scoped to each state root and cache method wrappers per proxy.

### Patch Changes

- 5e29f0c: Store a single scope cleanup directly and allocate an array only for multiple callbacks. Release drained cleanup lists so live bindings can return to an empty state.
- 5e29f0c: Avoid scheduling a disposed effect when its own cleanup or a child's cleanup writes to one of its dependencies.
- 5e29f0c: Speed up disposal of scopes with multiple cleanups by dropping the list's reference to the callbacks before running them and skipping array truncation.
- 5e29f0c: Release the final cleanup and its captured values when an effect is disposed, even if the caller keeps the disposer or the cleanup throws.
- 5e29f0c: Skip eager and deferred effects created under a disposed owner. Child scopes of a disposed parent now start closed and skip their callbacks.
- 5e29f0c: Prevent an effect from running again or calling its cleanup twice when a computed dependency disposes it during source validation.
- 5e29f0c: Prevent an effect from subscribing to new dependencies after it stops during its callback. Run any cleanup returned after disposal immediately and exactly once.

## 2.3.1

### Patch Changes

- cac9e16: Reduce dependency tracking overhead by avoiding a temporary closure on each computed recomputation and effect run.
- d0d7ff8: Reduce memory use by sharing an empty dependents set across effects and computeds. A computed gets its own set when its first live consumer subscribes.
- 5c8a9fa: Reuse the same comparator when sorting out-of-order effect batches to avoid allocating a function on each sorted flush.

## 2.3.0

### Minor Changes

- 0dc6d10: Track effects and child scopes in one circular doubly linked list. Manual disposal unlinks registrations immediately. Registry storage and teardown scans stay proportional to live registrations as long-lived scopes add and dispose effects and child scopes.
  
  Effects and child scopes now clean up in reverse registration order from the same list. The scope then runs its `onDispose` callbacks in registration order.

### Patch Changes

- a3c7fdf: Clarify that callers should keep and call the disposer for effects created outside a scope. A reachable source can keep an effect subscribed after its disposer is dropped.
- 913fa9e: Clear a scope's effect registrations together after disposing its effects, avoiding a separate slot write for each effect during scope teardown.
- 8670204: Speed up effect notification by skipping the empty dependent traversal after queueing an effect.

## 2.2.7

### Patch Changes

- dbc9d0c: Unsubscribe disposed effects from their reactive sources even when their final cleanup throws, so live sources can release the disposed effects.

## 2.2.6

### Patch Changes

- f3b3caa: Remove manually disposed effects from their owning scope so their callbacks and captured objects can be collected while the scope is still alive.

## 2.2.5

### Patch Changes

- 9708499: Remove failed eager effects from their owning scope so their callbacks and captured objects can be collected before the scope is disposed.

## 2.2.4

### Patch Changes

- 8a6cc3e: Dispose eager effects when their initial callback throws, removing subscriptions and preventing queued or future runs before rethrowing the original error.

## 2.2.3

### Patch Changes

- 9286052: Prevent effect cleanup from running more than once when its disposer is called repeatedly or its owning scope is disposed after manual disposal.

## 2.2.2

### Patch Changes

- 84c5ce3: Reduce tracking overhead for consecutive repeated signal and state reads and skip unnecessary effect and computed re-runs when mixing direct and computed dependencies.

  Preserve reentrant source notifications and detach obsolete dependencies during repeated reads. Validate cached computeds before they become live, restore dependency tracking after polling errors, and finish invalidating dependencies before running synchronous effects.

## 2.2.1

### Patch Changes

- 671ac02: Improve store performance by reducing proxy cache lookups, dependency tracking work, non-live source cleanup, and effect flush overhead.

## 2.2.0

### Minor Changes

- ddddcdb: added getParentScope API

## 2.1.0

### Minor Changes

- 342b5ee: - feat: added eager option for effect
  - fix: scope preserved for sub scopes during reruns

## 2.0.3

### Patch Changes

- e1a352e: remove src from package

## 2.0.2

### Patch Changes

- dcb7ca7: remove comments, flatten packages

## 2.0.1

### Patch Changes

- 252ad95: readme updates

## 2.0.0

### Major Changes

- ac961c9: Complete rewrite with new reactive primitives API:

  - `state()` replaces `createStore()` for creating reactive proxies
  - `effect()` for reactive subscriptions (replaces callback-based subscriptions)
  - `computed()` for lazy, cached derived values
  - `signal()` for simple reactive values
  - `flushEffects()` for synchronous effect execution
  - `setScheduler()` for custom scheduling
  - `untracked()` to read values without tracking
  - Automatic batching of synchronous updates
  - Fine-grained dependency tracking
  - Liveliness memory management for computeds
  - Diamond problem solved (effects run once per batch)
  - ESM only, removed CJS and UMD builds

### Minor Changes

- c92a780: allow Set, Map and potentially other native containers to be proxied correctly

## 1.6.2

### Patch Changes

- e157d13: use prune on package.json

## 1.6.1

### Patch Changes

- fb2351d: added subpath exports types

## 1.6.0

### Minor Changes

- 890ab16: added rxjs support

## 1.5.2

### Patch Changes

- c59d365: fix documentation because we export 2 functions from `core` already for some time

## 1.5.1

### Patch Changes

- 77b2fe3: added generic parameter in example

## 1.5.0

### Minor Changes

- 11ccb93: added select() helper and updated documentation

## 1.4.1

### Patch Changes

- 118f643: Angular toSignal:
  - use hard link to signal
  - use untracked when setting signal state

## 1.4.0

### Minor Changes

- a1039b6: added angular signals basic implementation

## 1.3.6

### Patch Changes

- 552eed5: update to a newer project structure

## 1.3.5

### Patch Changes

- 2914a39: Updated readme files

## 1.3.4

### Patch Changes

- 334ff44: fixed spelling in readmes, added links to changelogs

# [@slimlib/store-v1.3.3](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.3.2...@slimlib/store-v1.3.3) (2022-12-20)

### Bug Fixes

- added LICENSE to files, fixed README path ([4880527](https://github.com/kshutkin/slimlib/commit/4880527d54cf874317b18926856bdb01c16fa6cf))
- update pkgbld-internal one more time ([63efced](https://github.com/kshutkin/slimlib/commit/63efced8ec63a8331b4ddf8618d46a8a89419482))

# [@slimlib/store-v1.3.2](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.3.1...@slimlib/store-v1.3.2) (2022-11-01)

### Bug Fixes

- added keywords ([4477f88](https://github.com/kshutkin/slimlib/commit/4477f8864e45deba1d9275ddc9dd462b3bdd9860))

# [@slimlib/store-v1.3.1](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.3.0...@slimlib/store-v1.3.1) (2022-10-20)

### Bug Fixes

- build on node => 16 but not specify this as requirement in packages ([00a42ff](https://github.com/kshutkin/slimlib/commit/00a42ffb747ae4a58f2b9e96d7cc93b3d71edb99))
- use new pkgbld, fixes exports in subpackages ([d84b5f3](https://github.com/kshutkin/slimlib/commit/d84b5f3c6266f7f6f011110954f52fbf40df32db))

# [@slimlib/store-v1.3.0](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.2.0...@slimlib/store-v1.3.0) (2022-07-03)

### Features

- trigger notifications function (resolves [#8](https://github.com/kshutkin/slimlib/issues/8)) ([a5587b8](https://github.com/kshutkin/slimlib/commit/a5587b86861c5beac2a6e6b4081b3ef7f1b584ae))

# [@slimlib/store-v1.2.0](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.1.3...@slimlib/store-v1.2.0) (2022-07-03)

### Features

- unwrapValue (resolves [#7](https://github.com/kshutkin/slimlib/issues/7)) ([b86fc07](https://github.com/kshutkin/slimlib/commit/b86fc076b390d64edc717c4d54c3e5de1e601df7))

# [@slimlib/store-v1.1.3](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.1.2...@slimlib/store-v1.1.3) (2022-07-03)

### Bug Fixes

- add stores to dependencies lists (fixes [#6](https://github.com/kshutkin/slimlib/issues/6)) ([4b80625](https://github.com/kshutkin/slimlib/commit/4b80625ccc4b62df8ad7ced1c75803d158beb377))

# [@slimlib/store-v1.1.2](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.1.1...@slimlib/store-v1.1.2) (2022-03-23)

### Bug Fixes

- readme links ([fbeb35d](https://github.com/kshutkin/slimlib/commit/fbeb35dc30ed5e0e59bfcabed314ffaeb2eaac2b))

# [@slimlib/store-v1.1.1](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.1.0...@slimlib/store-v1.1.1) (2022-03-23)

### Bug Fixes

- export ./package.json ([1d04da5](https://github.com/kshutkin/slimlib/commit/1d04da5bf8d8b5b9d5de6099b6ee70d3bc448e40))

# [@slimlib/store-v1.1.0](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.0.1...@slimlib/store-v1.1.0) (2022-02-26)

### Features

- implement subpackages to support some SPA libraries ([#4](https://github.com/kshutkin/slimlib/issues/4)) ([d460d7f](https://github.com/kshutkin/slimlib/commit/d460d7fc4bc7343de699f61e322b87a0aa32cf99))

# [@slimlib/store-v1.0.1](https://github.com/kshutkin/slimlib/compare/@slimlib/store-v1.0.0...@slimlib/store-v1.0.1) (2022-02-23)

### Bug Fixes

- prevent storing of Proxified objects in underlying storage ([8888779](https://github.com/kshutkin/slimlib/commit/8888779fe26fb3a901c9deb08ebc017424b73cc5))

# @slimlib/store-v1.0.0 (2022-02-19)

### Bug Fixes

- scope ([04d696b](https://github.com/kshutkin/slimlib/commit/04d696bc5bf208f5d127997fa85f345756a96c78))

### Features

- store ([#3](https://github.com/kshutkin/slimlib/issues/3)) ([109752f](https://github.com/kshutkin/slimlib/commit/109752f12d4af4ee514b5e1c21f5a9c4b7fc5c91))
