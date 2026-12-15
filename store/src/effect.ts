import {
    batchedAddNew,
    checkSources,
    clearSources,
    createNode,
    endTracking,
    noopGetter,
    scheduleFlush,
    startTracking,
    tracked,
} from './core';
import { cycleMessage, registerEffect, unregisterEffect, warnIfNoActiveScope } from './debug';
import { type DisposerList, drainDisposers, getList, initOwner, unlinkDisposer } from './disposer-list';
import { Flag } from './flags';
import { activeScope, setActiveScope } from './globals';
import { trackSymbol } from './symbols';
import type { DisposalOwner } from './internal-types';
import type { EffectCleanup } from './types';

// biome-ignore lint/suspicious/noConstEnum: optimization
const enum EffectOptionsValues {
    DEFERRED = 0, // Default behavior: schedule effect to run in a microtask after the current execution context
    EAGER = 1 << 0, // Run effect immediately during setup instead of scheduling a microtask
}

/**
 * Bitflag-style options controlling effect creation.
 *
 * Pass one of these values as the second argument to {@link effect}.
 *
 * Today only the first-run scheduling mode is encoded; future flags will be
 * combinable via bitwise OR. Internal callers in @slimlib/* can also pass the
 * raw numeric literals (`0` for DEFERRED, `1` for EAGER) to avoid pulling the
 * enum-like struct into their bundle.
 *
 * | Member     | Value | First run                                              | Error handling                                                                                  |
 * | ---------- | ----- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
 * | `DEFERRED` | `0`   | Scheduled on the active scheduler (default microtask). | Caught by the flush loop and logged via `console.error` — caller of `effect()` never sees them. |
 * | `EAGER`    | `1`   | Runs synchronously inside the `effect()` call.         | Thrown synchronously to the caller — preserves the stack trace and is catchable with try/catch. |
 *
 * Behavior shared by both modes:
 *  - Dependency tracking is identical: signals/state/computed reads inside the
 *    callback subscribe the effect to re-run on change.
 *  - Re-runs (after the first one) always go through the scheduler.
 *  - The returned dispose function and the optional cleanup-function-return
 *    contract are identical.
 *
 * Implications worth knowing:
 *  - Both modes make the effect the active owner while its callback runs.
 *    Nested effects and scopes are disposed when that effect stops.
 *  - Choosing `EAGER` does not change re-run semantics; only the first run is
 *    promoted from a microtask to inline execution. The dispose function
 *    and cleanup-return contract are identical between modes.
 */
export const EffectOptions = {
    DEFERRED: 0,
    EAGER: 1,
} as const;

/**
 * Numeric union of the values in {@link EffectOptions} (`0 | 1`). Accepted as
 * the second argument to {@link effect}.
 */
export type EffectOptions = (typeof EffectOptions)[keyof typeof EffectOptions];

/**
 * Effect creation counter - increments on every effect creation
 * Used to maintain effect execution order by creation time
 */
let effectCreationCounter = 0;

/**
 * Creates a reactive effect that runs when dependencies change.
 *
 * If the active owner is already disposed, both modes skip setup and return a no-op disposer.
 * If the effect stops during its callback, subsequent reads do not subscribe it
 * and any cleanup returned by the callback runs immediately.
 *
 * @param callback - Function to run; may return an {@link EffectCleanup} to be
 *                   invoked before each re-run and on dispose.
 * @param eager    - One of {@link EffectOptions}. Default `DEFERRED` schedules
 *                   the first run on the active scheduler. `EAGER` runs the
 *                   first invocation synchronously inside `effect()` — errors
 *                   propagate to the caller (catchable with try/catch),
 *                   whereas errors in deferred first runs are caught by the
 *                   flush loop and reported via `console.error`.
 * @returns        - Dispose function that stops re-runs and invokes the last
 *                   cleanup.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: void is semantically correct here - callback may return nothing or a cleanup function
export const effect = (callback: () => void | EffectCleanup, eager: EffectOptions = EffectOptionsValues.DEFERRED): (() => void) => {
    const parent = activeScope;
    let head: DisposerList | undefined;
    if (parent !== undefined) {
        head = getList(parent);
        if (head === undefined) return noopGetter;
    }

    // Register effect for GC tracking (only in DEV mode)
    const gcToken = registerEffect();

    // Warn if effect is created without an active scope (only in DEV mode when enabled)
    warnIfNoActiveScope(parent);

    // Define the runner function BEFORE creating the node so that $_fn
    // is a function from the start (Fix #1: avoids hidden class transition
    // from undefined → function on the $_fn field).
    const runner = () => {
        // Skip if effect was disposed (may still be in batched queue from before disposal)
        if (dispose[trackSymbol] === undefined) {
            return;
        }

        // Cycle detection: if this node is already being computed, we have a cycle
        const flags = node.$_flags;
        if ((flags & Flag.COMPUTING) !== 0) {
            throw new Error(cycleMessage);
        }

        // ----------------------------------------------------------------
        // PULL PHASE: Verify if sources actually changed before running
        // ----------------------------------------------------------------
        // Bail-out optimization: if only CHECK flag is set (not DIRTY),
        // verify sources when any computed dependencies could cut off the update.
        // Direct-only consumers already received a source notification.
        if ((flags & (Flag.DIRTY | Flag.CHECK | Flag.HAS_COMPUTED_SOURCE)) === (Flag.CHECK | Flag.HAS_COMPUTED_SOURCE)) {
            // PULL: Check direct-source versions and read computed sources
            // If false, sources didn't change - clear CHECK flag and skip
            // If true, sources changed or errored - proceed to run
            if (!checkSources(node.$_sources)) {
                // Preserve DISPOSED if a computed stopped this effect without changing value.
                node.$_flags &= ~Flag.CHECK;
                return;
            }
            // Refreshing a computed can dispose this effect and run its cleanup.
            if (dispose[trackSymbol] === undefined) return;
        }

        const previousScope = activeScope;
        const prevTracked = tracked;
        const prev = startTracking(node);
        setActiveScope(dispose);

        // ----------------------------------------------------------------
        // PULL PHASE: Execute effect and track dependencies
        // ----------------------------------------------------------------
        try {
            // A child cleanup can stop this effect while the previous subtree drains.
            const cleanup = node.$_value;
            if (typeof cleanup === 'function') {
                node.$_value = undefined;
                cleanup();
                if (dispose[trackSymbol] === undefined) return;
            }
            const nextCleanup = callback();
            if (typeof nextCleanup === 'function') {
                // Disposal may have finished before the callback returned its cleanup.
                if (dispose[trackSymbol] === undefined) nextCleanup();
                else node.$_value = nextCleanup;
            }
        } finally {
            setActiveScope(previousScope);
            endTracking(node, prev, prevTracked);
        }
    };

    const effectId = ++effectCreationCounter;
    const node = createNode(Flag.DIRTY | Flag.EFFECT, effectId, runner, Object.is);

    const dispose = ((flag?: symbol) => {
        // Manual disposal may be followed by scope disposal or cleanup re-entry.
        const children = dispose[trackSymbol] as DisposerList | null | undefined;
        if (children !== undefined) {
            registration = unlinkDisposer(registration, flag);
            dispose[trackSymbol] = undefined;
            node.$_flags |= Flag.DISPOSED;
            // Unregister from GC tracking (only in DEV mode)
            unregisterEffect(gcToken);
            try {
                if (children !== null) drainDisposers(children);
                // A retained disposer must release the final cleanup even if it throws.
                const cleanup = node.$_value;
                node.$_value = undefined;
                if (typeof cleanup === 'function') cleanup();
            } finally {
                clearSources(node);
            }
        }
    }) as DisposalOwner;

    let registration = initOwner(dispose, parent, head);

    // ----------------------------------------------------------------
    // Initial scheduling (triggers first PULL when flush runs)
    // ----------------------------------------------------------------
    // Trigger first run via batched queue
    // node is already dirty
    if (eager === EffectOptionsValues.DEFERRED) {
        batchedAddNew(node, effectId);
        scheduleFlush();
    } else {
        // For eager effects, run immediately (in the same tick) instead of
        // scheduling a microtask. Errors thrown by the first run propagate
        // synchronously to the caller of effect() — by design: this gives a
        // useful stack trace and lets surrounding code handle the failure
        // with try/catch. (Deferred runs cannot do this because the runner
        // executes inside a queueMicrotask callback, where thrown errors
        // would become unhandled rejections; the flush loop logs them via
        // console.error instead.)
        try {
            runner();
        } catch (error) {
            dispose();
            throw error;
        }
    }

    return dispose;
};
