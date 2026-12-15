[![Branch coverage](https://raw.githubusercontent.com/kshutkin/slimlib/coverage/store/badge.svg)](https://github.com/kshutkin/slimlib/tree/coverage/store/coverage)

# Store

Reactive state management for SPAs with automatic dependency tracking.

## Why This Library

It is mostly DX. I don't want mandatory scopes, explicit batches, or non-tree-shakable code in my apps, and that's what I provide.

It also works really well with imperative code because the state primitive is Proxy-based (at the same time it works with native objects like Set or Map without any wrappers, a wrapper will be more optimized, but it is not required).

- **Relatively small and tree shakable** - less than 5KiB minified, you pay only for what you use
- **GC friendly** - unreachable signals, state, computeds, and effects can be collected, even when they reference one another
- **Easy batching** - by default it is batched to the next microtask, but it is configurable
- **Relatively fast** - it is not faster than Alien Signals, but faster than other big frameworks (it truly depends on the scenario)
- **Proxy-based state** - easy to understand imperative code, signal alternative is also provided
- **Dev mode** - you get warnings when you do stupid things

[Changelog](./CHANGELOG.md)

## Installation

```bash
npm install @slimlib/store
```

## Quick Start

```js
import { state, effect, computed } from "@slimlib/store";

// Create a reactive store
const store = state({ count: 0, name: "test" });

// Effects automatically track dependencies and re-run when they change
const dispose = effect(() => {
  console.log("Count:", store.count);
});
// Logs: "Count: 0" (on next microtask)

// Computed values are lazy and cached
const doubled = computed(() => store.count * 2);

// Updates trigger effects automatically
store.count = 5;
// Logs: "Count: 5" (on next microtask)

console.log(doubled()); // 10

// Stop the effect when done
dispose();
```

## API

### Reactive Primitives

#### `state<T>(object?: T): T`

Creates a reactive store from an object. Returns a proxy that tracks property access for dependency tracking.

```js
const store = state({ user: { name: "John" }, items: [] });

store.user.name = "Jane"; // Triggers effects that depend on user.name
store.items.push("item"); // Triggers effects that depend on items
```

#### `signal<T>(initialValue?: T): (() => T) & { set: (value: T) => void }`

Creates a simple reactive signal. Returns a function to read the value with a `set` method to update it.

```js
import { signal, effect } from "@slimlib/store";

const count = signal(0);

effect(() => {
  console.log("Count:", count());
});

count.set(5); // Effect runs after microtask
console.log(count()); // 5
```

#### `computed<T>(getter: () => T, equals?: (a: T, b: T) => boolean): () => T`

Creates a computed value that is lazily evaluated and cached until dependencies change. Returns a function that retrieves the computed value.

- `getter` - Function that computes the value
- `equals` - Optional equality function (defaults to `Object.is`). Return `true` if values are equal (skip update).

```js
const store = state({ items: [1, 2, 3] });

const sum = computed(() => store.items.reduce((a, b) => a + b, 0));
const doubled = computed(() => sum() * 2);

console.log(doubled()); // 12

store.items.push(4);
console.log(doubled()); // 20
```

Consecutive reads of the same signal or state property share a dependency entry when they observe the same value and no notification occurs for that source between reads. Consecutive reads of the same computed share an entry when they observe the same version. This reduces dependency-tracking overhead while preserving changes made between reads.

Effects and computed values used by effects skip unnecessary re-runs when their computed dependencies remain equal, even if they also read signals or state properties directly. For example, an effect reading a user name and a computed item count will not re-run when the items change but the count stays the same, unless the user name also notifies a change. Skipped effects do not run their cleanup callbacks. Direct signal and state notifications still trigger updates, including changes reverted within a batch and state method calls that leave a property's value unchanged.

##### Reactive vs Imperative Usage

Computeds support two usage patterns:

**Reactive** - tracked by effects, automatically re-evaluated:

```js
const count = signal(0);
const doubled = computed(() => count() * 2);

effect(() => {
  console.log(doubled()); // Re-runs when count changes
});
```

**Imperative** - called directly from regular code on-demand:

```js
const count = signal(0);
const doubled = computed(() => count() * 2);

// No effect needed - just read when you want
console.log(doubled()); // 0

count.set(5);
console.log(doubled()); // 10 - recomputes on demand
```

Both patterns can coexist. A computed stays connected to its sources as long as it's referenced, regardless of whether any effect tracks it. This allows computeds to be used as derived getters in imperative code while still participating in the reactive graph when needed.

#### `effect(callback: () => void | EffectCleanup, eager?: EffectOptions): () => void`

Creates a reactive effect that runs when its dependencies change. Returns a dispose function.

- `callback` - Effect function that optionally returns a cleanup function (`EffectCleanup = () => void`)
- `eager` - Optional. One of `EffectOptions.DEFERRED` (default, `0`) or `EffectOptions.EAGER` (`1`). Controls when and how the **first** run executes — see [Effect creation modes](#effect-creation-modes) below.
- Effects run on the next microtask (not synchronously) by default
- Multiple synchronous changes are automatically batched
- The cleanup function runs before each re-execution and when the effect is disposed
- If you create an effect outside a scope, keep its disposer and call it when you’re done. A reachable source can keep the effect subscribed after you drop the disposer.

```js
import { effect, state } from "@slimlib/store";

const store = state({ count: 0 });

// Keep the disposer so you can stop the effect later
const dispose = effect(() => {
  console.log(store.count);

  // Optional: return cleanup function
  return () => {
    console.log("Cleaning up...");
  };
});

store.count = 1;
await Promise.resolve(); // Let the scheduled first run finish

dispose(); // Stop the effect, run cleanup
```

##### Effect creation modes

```js
import { effect, EffectOptions } from "@slimlib/store";

effect(fn);                          // DEFERRED (default)
effect(fn, EffectOptions.EAGER);     // first run is synchronous
```

| Mode       | Value | First run                                          | Errors on first run                                                        |
| ---------- | ----- | -------------------------------------------------- | -------------------------------------------------------------------------- |
| `DEFERRED` | `0`   | Scheduled on the active scheduler (default microtask). | Caught by the flush loop and logged via `console.error`. Caller never sees them — `queueMicrotask` callbacks have no `try/catch` boundary, so propagating them would surface as unhandled rejections. |
| `EAGER`    | `1`   | Runs synchronously inside the `effect()` call.     | **Propagate synchronously to the caller** — preserves the stack trace, and you can wrap `effect()` in `try/catch` to recover. |

Shared by both modes:

- Dependency tracking is identical.
- Re-runs (after the first one) always go through the scheduler.
- The returned dispose function and optional cleanup-return contract are identical.

When to choose `EAGER`:

- You need the effect's side effects (DOM writes, signal initialisation, sub-scope setup) to be visible before `effect()` returns. This is how `@slimlib/jsx` wires reactive attributes and reactive children: the first paint must happen during `render()`, not on a later microtask.
- You want errors in the initial run to be catchable at the call site, not silently logged.

When to stick with `DEFERRED`:

- You want multiple synchronous signal mutations to coalesce into a single first run.
- You explicitly want the queueMicrotask error-swallowing semantics.

In both modes, the effect becomes `activeScope` while its callback runs. The effect owns nested effects and scopes created during its runs. They survive re-runs and are disposed when the effect stops.

A scope or effect can be disposed while its callback is still running. If you create an effect while that disposed owner is still active, both modes skip setup and return a no-op disposer.

If an effect stops during its own callback, the callback can finish. Further reads no longer subscribe the effect, and any cleanup it returns runs immediately, exactly once.

The constants are also available as raw numeric literals (`0`, `1`). Internal slimlib packages pass the literal to keep the `EffectOptions` struct out of their bundle; library consumers should prefer the named constants for readability.

For managing multiple effects, use a `scope`:

```js
import { scope, effect, state } from "@slimlib/store";

const store = state({ count: 0 });

const ctx = scope(() => {
  effect(() => console.log("Effect 1:", store.count));
  effect(() => console.log("Effect 2:", store.count));
});

ctx(); // Dispose all effects at once
```

### Scope Management

#### `scope(callback?, parent?): Scope`

Creates a reactive scope for tracking effects. Effects created within a scope are automatically tracked and disposed together when the scope is disposed. This is useful for managing component lifecycles or grouping related effects.

```js
import { scope, effect, state } from "@slimlib/store";

const store = state({ count: 0 });

// Create a scope with callback
const ctx = scope((onDispose) => {
  effect(() => console.log(store.count));

  // Register cleanup to run when scope is disposed
  onDispose(() => console.log("Scope disposed"));
});

// Extend the scope (add more effects)
ctx((onDispose) => {
  effect(() => console.log("Another effect:", store.count));
});

// Dispose all effects and run cleanup handlers
ctx();
```

**Parameters:**

- `callback` - Optional function receiving an `onDispose` callback for registering cleanup handlers
- `parent` - Optional parent scope. When omitted, the scope belongs to the current `activeScope`, which can also be an effect.

**Returns:** A scope function (`ctx`) that:

- `ctx(callback)` - Runs callback in scope context, returns `ctx` for chaining
- `ctx()` - Disposes scope and all tracked effects, returns `undefined`

**Note:** All operations on a disposed scope are safe no-ops. Disposing multiple times, extending, or registering cleanup handlers after disposal will silently do nothing. Cleanup handlers only run once. A child scope created with a disposed parent starts disposed and skips its initial callback.

##### Hierarchical Scopes

Scopes can be nested. When a parent scope is disposed, all child scopes are also disposed:

```js
const outer = scope(() => {
  effect(() => console.log("Outer effect"));

  // Inner scope automatically becomes child of outer
  const inner = scope(() => {
    effect(() => console.log("Inner effect"));
  });
});

outer(); // Disposes both outer AND inner effects
```

Create a detached scope while there is no active owner. Passing `undefined` as the parent also defaults to the current owner.

```js
const detached = scope(() => {
  effect(() => console.log("Detached"));
});
```

#### `activeScope`

A live binding of type `ScopeParent | undefined`. It points to the current scope or effect and can be passed to `getParentScope()`. To run a callback in a specific scope, keep the callable handle returned by `scope()`.

```js
import { activeScope, scope } from "@slimlib/store";

console.log(activeScope); // undefined

scope(() => {
  console.log(activeScope); // the current scope
});

console.log(activeScope); // undefined
```

#### `setActiveScope(scope?): void`

Sets or clears the active owner for nested effects and scopes.

```js
import { setActiveScope, scope, effect, state } from "@slimlib/store";

const store = state({ count: 0 });
const appScope = scope();

// Set as the default scope for all effects
setActiveScope(appScope);

// This effect is tracked to appScope
effect(() => console.log(store.count));

// Clear the active scope
setActiveScope(undefined);

// Dispose all effects
appScope();
```

This is useful for frameworks that want a single root scope for all effects created during component initialization.

### Scheduling and Execution

#### `flushEffects(): void`

Executes pending effects without waiting for the scheduler. If a flush is already running, the call returns immediately and requests another pass. The active flush runs that pass after its current batch, before the outer flush returns.

```js
const store = state({ count: 0 });

let runs = 0;
effect(() => {
  store.count;
  runs++;
});

flushEffects(); // runs = 1 (initial run)

store.count = 1;
store.count = 2;
flushEffects(); // runs = 2 (batched update executed immediately)
```

#### `setScheduler(fn: (callback: () => void) => void): void`

Sets a custom scheduler function for effect execution. By default, effects are scheduled using `queueMicrotask`. You can replace it with any function that accepts a callback.

With a synchronous scheduler, all affected dependencies are invalidated before effects run for a source write or a state method call, so effects observe consistent direct and computed values.

```js
import { setScheduler } from "@slimlib/store";

// Use setTimeout instead of queueMicrotask
setScheduler((callback) => setTimeout(callback, 0));

// Or use requestAnimationFrame for UI updates
setScheduler((callback) => requestAnimationFrame(callback));
```

#### `setMaxFlushIterations(maxIterations: number): void`

Sets the maximum number of consecutive effect batches before Store logs an error and drops the remaining queued effects. The default is `100`. Pass a positive safe integer. Development builds throw a `RangeError` for invalid limits.

A batch counts as one iteration regardless of how many effects it contains. The count includes batches queued by running effects, even when the scheduler runs them in later microtasks. It resets when the queue drains. Short feedback loops can settle within the limit. A long chain of distinct effects can also reach the limit.

### Utilities

#### `untracked<T>(callback: () => T): T`

Execute a callback without tracking dependencies.

```js
const store = state({ a: 1, b: 2 });

effect(() => {
  console.log(store.a); // Tracked - effect re-runs when a changes

  const b = untracked(() => store.b); // Not tracked
  console.log(b);
});

store.b = 10; // Effect does NOT re-run
store.a = 5; // Effect re-runs
```

#### `unwrapValue<T>(value: T): T`

Gets the underlying raw object from a proxy.

```js
const store = state({ data: { x: 1 } });
const raw = unwrapValue(store); // Returns the original object
```

### Debug Configuration

#### `debugConfig(flags: number): void`

Configure debug behavior using a bitfield of flags.

```js
import { debugConfig, WARN_ON_WRITE_IN_COMPUTED } from "@slimlib/store";

// Enable warnings when writing to signals/state inside a computed
debugConfig(WARN_ON_WRITE_IN_COMPUTED);

// Disable all debug flags
debugConfig(0);
```

##### `WARN_ON_WRITE_IN_COMPUTED`

When enabled, logs a warning to the console if you write to a signal or state inside a computed. This helps catch a common mistake where the computed will not re-run when the written value changes, potentially leading to stale values.

```js
import { debugConfig, WARN_ON_WRITE_IN_COMPUTED } from "@slimlib/store";

debugConfig(WARN_ON_WRITE_IN_COMPUTED);

const counter = signal(0);
const other = signal(0);

const doubled = computed(() => {
  other.set(counter() * 2); // ⚠️ Warning logged!
  return counter() * 2;
});
```

**Note**: This warning only appears in development mode (when `esm-env`'s `DEV` flag is true). In production builds, the warning code is completely eliminated via dead code elimination when bundlers replace the `DEV` constant with `false`.

For zero-cost production builds, configure your bundler to replace the `DEV` constant. With Vite/Rollup, this happens automatically based on the build mode.

##### `SUPPRESS_EFFECT_GC_WARNING`

By default in development mode, the library can warn when an effect is garbage collected without being disposed.

```js
// This can trigger a warning in development mode:
(() => {
  const store = state({ count: 0 });
  effect(() => {
    console.log(store.count);
  });
})();
// Once the scheduled run finishes, the store and effect can be collected together.
```

The warning includes a stack trace showing where the orphaned effect was created, making it easy to track down the issue.

Use the `SUPPRESS_EFFECT_GC_WARNING` flag to suppress this diagnostic, for example in tests.

```js
import { debugConfig, SUPPRESS_EFFECT_GC_WARNING } from "@slimlib/store";

// Suppress the GC warning
debugConfig(SUPPRESS_EFFECT_GC_WARNING);

// Combine with other flags
debugConfig(WARN_ON_WRITE_IN_COMPUTED | SUPPRESS_EFFECT_GC_WARNING);
```

**Best Practice**: Always properly dispose effects by either:

- Calling the returned dispose function
- Creating effects within a `scope()` that gets disposed
- Using `setActiveScope()` to track effects to a parent scope

**Note**: This warning uses `FinalizationRegistry` internally and only runs in development mode. The entire mechanism is eliminated in production builds.

##### `WARN_ON_UNTRACKED_EFFECT`

When enabled, warns when effects are created without an active scope. This is an allowed pattern, but teams may choose to enforce scope usage for better effect lifecycle management.

```js
import { debugConfig, WARN_ON_UNTRACKED_EFFECT } from "@slimlib/store";

debugConfig(WARN_ON_UNTRACKED_EFFECT);

// ⚠️ This will now trigger a warning:
const dispose = effect(() => {
  console.log("No active scope!");
});

// No warning when using a scope:
const ctx = scope(() => {
  effect(() => {
    console.log("Tracked by scope");
  });
});
```

This warning is disabled by default because creating effects without a scope is a valid pattern - developers simply need to manage the dispose function manually. However, teams that prefer all effects to be tracked by scopes can enable this warning to enforce that convention.

**Note**: This warning only runs in development mode and is completely eliminated in production builds.

## Features

### Automatic Batching

Multiple synchronous updates are automatically batched:

```js
const store = state({ a: 0, b: 0 });

let runs = 0;
effect(() => {
  store.a;
  store.b;
  runs++;
});

flushEffects(); // runs = 1 (initial)

store.a = 1;
store.b = 2;
store.a = 3;

flushEffects(); // runs = 2 (single batched update)
```

### Fine-Grained Tracking

Effects only re-run when their specific dependencies change:

```js
const store = state({ name: "John", age: 30 });

effect(() => console.log("Name:", store.name));
effect(() => console.log("Age:", store.age));

store.name = "Jane"; // Only first effect runs
store.age = 31; // Only second effect runs
```

### Conditional Dependencies

Dependencies are tracked dynamically based on execution path:

```js
const store = state({ flag: true, a: 1, b: 2 });

effect(() => {
  console.log(store.flag ? store.a : store.b);
});

store.b = 10; // Effect does NOT run (b not tracked when flag is true)
store.flag = false; // Effect runs, now tracks b instead of a
store.b = 20; // Effect runs
store.a = 5; // Effect does NOT run (a not tracked when flag is false)
```

### Error Handling in Computeds

This library follows the [TC39 Signals proposal](https://github.com/tc39/proposal-signals) for error handling:

> Like Promises, Signals can represent an error state: If a computed Signal's callback throws, then that error is cached just like another value, and rethrown every time the Signal is read.

When a computed throws an error during evaluation, the error is **cached** and the computed is marked as clean. Subsequent reads will rethrow the cached error without re-executing the callback, until a dependency changes:

```js
const store = state({ value: -1 });
let callCount = 0;

const safeSqrt = computed(() => {
  callCount++;
  if (store.value < 0) {
    throw new Error("Cannot compute square root of negative number");
  }
  return Math.sqrt(store.value);
});

// First read throws
try {
  safeSqrt();
} catch (e) {
  console.log(e.message); // "Cannot compute square root of negative number"
}
console.log(callCount); // 1

// Second read rethrows the CACHED error (callback is NOT called again)
try {
  safeSqrt();
} catch (e) {
  console.log(e.message); // "Cannot compute square root of negative number"
}
console.log(callCount); // Still 1 - callback was not re-executed

// Fix the data - this marks the computed as needing re-evaluation
store.value = 4;

// Computed recovers automatically
console.log(safeSqrt()); // 2
console.log(callCount); // 3 - callback was called again
```

Key behaviors (per TC39 Signals proposal):

- Errors **are cached** - the computed will NOT retry on subsequent reads
- The cached error is rethrown on every read until a dependency changes
- When a dependency changes, the computed is marked for re-evaluation
- The computed remains connected to its dependencies even after an error
- Effects that read throwing computeds should handle errors appropriately

### Cycle Detection

This library follows the [TC39 Signals proposal](https://github.com/tc39/proposal-signals) for cycle detection:

> It is an error to read a computed recursively.

When a computed signal attempts to read itself (directly or indirectly through other computeds), an error is thrown immediately:

```js
// Direct self-reference
const self = computed(() => self() + 1);
self(); // throws: "Detected cycle in computations."

// Indirect cycle through multiple computeds
const a = computed(() => b() + 1);
const b = computed(() => a() + 1);
a(); // throws: "Detected cycle in computations."
```

Key behaviors:

- Cycles are detected at runtime when the cycle is actually traversed
- The error is thrown immediately, not cached like regular computed errors
- Computeds can recover if their dependencies change to break the cycle:

```js
const store = state({ useCycle: true, value: 10 });

const a = computed(() => {
  if (store.useCycle) {
    return b() + 1; // Creates cycle when useCycle is true
  }
  return store.value;
});
const b = computed(() => a() + 1);

a(); // throws: "Detected cycle in computations."

store.useCycle = false; // Break the cycle
a(); // 10 - works now!
b(); // 11
```

### Scoped Effects

When you need an effect that owns inner effects (so they're automatically disposed when the outer effect re-runs), create a scope inside the effect:

```js
import { effect, scope, state } from "@slimlib/store";

const store = state({ items: ["a", "b", "c"] });

effect(() => {
  const innerScope = scope();

  // Create inner effects for each item
  innerScope(() => {
    store.items.forEach((item) => {
      effect(() => {
        console.log("Item:", item);
      });
    });
  });

  // Dispose inner scope (and all inner effects) on re-run or dispose
  return () => innerScope();
});

// When items change, outer effect re-runs:
// 1. Returned cleanup runs, disposing innerScope and all inner effects
// 2. New inner effects are created for the new items
store.items = ["x", "y"];
```

You can wrap this pattern in a helper for reuse:

```js
import { effect, scope } from "@slimlib/store";

/**
 * Creates an effect that acts as a scope for inner effects.
 * Inner effects are automatically disposed when the outer effect re-runs.
 */
const scopedEffect = (callback) => {
  return effect(() => {
    const innerScope = scope();
    innerScope(callback);
    return () => innerScope();
  });
};

// Usage
const dispose = scopedEffect(() => {
  effect(() => console.log("Inner effect 1"));
  effect(() => console.log("Inner effect 2"));
});

dispose(); // Disposes outer effect and all inner effects
```

### Diamond Problem Solved

Effects run only once even when multiple dependencies change:

```js
const store = state({ value: 1 });
const a = computed(() => store.value + 1);
const b = computed(() => store.value + 2);

let runs = 0;
effect(() => {
  a() + b();
  runs++;
});

flushEffects(); // runs = 1

store.value = 10;
flushEffects(); // runs = 2 (not 3!)
```

### Automatic Memory Management

Computeds use a **liveness tracking** system for automatic memory management. When a computed has no live consumers (effects or other live computeds depending on it), it becomes "non-live" and removes itself from its source dependencies. This allows it to be garbage collected when no external references exist.

Key points:

- **No manual disposal needed for computeds** - they clean up automatically when unreferenced
- **Effects still require explicit disposal** via the returned function or scope cleanup
- **Push/pull hybrid** - live computeds receive push notifications, non-live computeds poll on read

## Migration from v1.x

v2.0 is a breaking change. Key differences:

| v1.x                                             | v2.x                         |
| ------------------------------------------------ | ---------------------------- |
| `const [proxy, store, notify] = createStore({})` | `const store = state({})`    |
| `store(callback)` for subscription               | `effect(() => { ... })`      |
| `store()` to get raw value                       | `unwrapValue(store)`         |
| `notify()` for manual notification               | Automatic (no manual notify) |

### Before (v1.x)

```js
const [state, store] = createStore({ count: 0 });
const unsubscribe = store((value) => console.log(value.count));
state.count = 1;
```

### After (v2.x)

```js
import { state, effect } from "@slimlib/store";

const store = state({ count: 0 });
const dispose = effect(() => console.log(store.count));
store.count = 1;
```

## Development Warnings

The library includes development-time warnings that help catch common mistakes. These warnings:

1. **Are DEV-only** - Only run when `esm-env`'s `DEV` flag is true
2. **Are tree-shakeable** - Completely eliminated in production builds

| Warning                      | Default     | Flag                                    |
| ---------------------------- | ----------- | --------------------------------------- |
| Effect GC'd without disposal | **Enabled** | `SUPPRESS_EFFECT_GC_WARNING` to disable |
| Writing in computed          | Disabled    | `WARN_ON_WRITE_IN_COMPUTED` to enable   |
| Effect without active scope  | Disabled    | `WARN_ON_UNTRACKED_EFFECT` to enable    |

### Configuring Warnings

```js
import {
  debugConfig,
  WARN_ON_WRITE_IN_COMPUTED,
  WARN_ON_UNTRACKED_EFFECT,
  SUPPRESS_EFFECT_GC_WARNING,
} from "@slimlib/store";

// Enable write-in-computed warnings
debugConfig(WARN_ON_WRITE_IN_COMPUTED);

// Warn when effects are created without a scope
debugConfig(WARN_ON_UNTRACKED_EFFECT);

// Suppress GC warnings (e.g., in tests)
debugConfig(SUPPRESS_EFFECT_GC_WARNING);

// Combine flags
debugConfig(
  WARN_ON_WRITE_IN_COMPUTED |
    WARN_ON_UNTRACKED_EFFECT |
    SUPPRESS_EFFECT_GC_WARNING
);

// Reset to defaults
debugConfig(0);
```

### Bundler Configuration

The warnings use `esm-env` for environment detection. Most bundlers handle this automatically:

- **Vite**: Works out of the box - uses `development` condition in dev, `production` in build
- **Rollup/Webpack**: Configure resolve conditions or use `@rollup/plugin-replace`

For truly zero-cost production builds (complete code elimination), ensure your bundler sets the appropriate conditions.

## Limitations

- Mixing proxied values and values from an underlying object can fail for equality checks
- Effects run on microtask by default, not synchronously (use `flushEffects()` for immediate execution)
- Effects are not removed until the next flush if they are already scheduled but disposed

## Similar Projects

- [Alien Signals](https://github.com/stackblitz/alien-signals)
- [Solid.js Signals](https://www.solidjs.com/docs/latest/api#createsignal) - similar reactive primitives
- [Valtio](https://github.com/pmndrs/valtio) - proxy-based state management
- [@preact/signals](https://github.com/preactjs/signals) - signals for Preact

## License

[MIT](https://github.com/kshutkin/slimlib/blob/main/LICENSE)
