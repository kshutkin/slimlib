/**
 * Core reactive system implementation using push/pull algorithm:
 *
 * PUSH PHASE: When a source value changes (signal/state write):
 *   - Increment globalVersion
 *   - Eagerly propagate CHECK flags to all dependents
 *   - Schedule effects for execution
 *
 * PULL PHASE: When a computed/effect is read:
 *   - Check if recomputation is needed (via flags and source versions)
 *   - Lazily recompute by pulling values from sources
 *   - Update cached value and version
 */

import { computedRead } from './computed';
import { Flag } from './flags';
import { maxFlushIterations, scheduler } from './globals';
import { unwrap } from './symbols';
import type { ReactiveNode, SourceLink } from './internal-types';

/**
 * No-op getter used as default for SourceDeps.$_getter to ensure all SourceDeps
 * instances have the same field representation (function, never undefined).
 * This avoids V8 field representation deopts when some sources have a getter
 * and others don't.
 */
/* v8 ignore next -- @preserve */
export const noopGetter = (): unknown => undefined;

/** Stable source metadata and an insertion-ordered list of live subscribers. */
export class SourceDeps {
    $_first: SourceLink | undefined;
    $_last: SourceLink | undefined;
    $_version = 0;
    $_getter: () => unknown;

    constructor(getter: () => unknown) {
        this.$_getter = getter;
    }
}

// A computed gets its own list on its first live subscription. Effects share this empty list.
export const EMPTY_DEPS = new SourceDeps(noopGetter);

// Short source lists can find repeat observations without an index.
const subscriptionIndexThreshold = 8;

/** Create a reactive node with identical field layout for computed and effect monomorphism. */
export const createNode = (flags: number, stamp: number, fn: () => unknown, equals: (a: unknown, b: unknown) => boolean): ReactiveNode => ({
    $_sources: undefined,
    $_sourceCursor: undefined,
    $_deps: EMPTY_DEPS,
    $_subscriptions: undefined,
    $_flags: flags,
    $_version: 0,
    $_value: undefined,
    $_stamp: stamp,
    $_fn: fn,
    $_equals: equals,
});

/** Track a source observation for a consumer, reusing or replacing the cursor entry. */
export const trackSource = (consumer: ReactiveNode, source: SourceLink['$_source'], version: number, storedValue: unknown): void => {
    const previous = consumer.$_sourceCursor;
    const existing = previous === undefined ? consumer.$_sources : previous.$_nextDep;

    if (existing === undefined || existing.$_source !== source) {
        // Detach the old suffix before a repeated read returns to user code.
        if (existing !== undefined) clearSources(consumer, previous);
        if (
            previous !== undefined &&
            previous.$_source === source &&
            source.$_getter !== undefined &&
            previous.$_version === version &&
            Object.is(previous.$_storedValue, storedValue)
        ) {
            return;
        }
        const link: SourceLink = {
            $_source: source,
            $_consumer: consumer,
            $_version: version,
            $_storedValue: storedValue,
            $_nextDep: undefined,
            $_prevSub: undefined,
            $_nextSub: undefined,
            $_subscription: undefined,
            $_observations: 0,
        };
        if (previous === undefined) {
            consumer.$_sources = link;
        } else {
            previous.$_nextDep = link;
        }
        consumer.$_sourceCursor = link;
        if ((consumer.$_flags & (Flag.EFFECT | Flag.LIVE)) !== 0) {
            attachSource(link);
        }
    } else {
        existing.$_version = version;
        existing.$_storedValue = storedValue;
        consumer.$_sourceCursor = existing;
    }
};

// biome-ignore lint/suspicious/noConstEnum: optimization
const enum FlushFlag {
    Scheduled = 1 << 0,
    Flushing = 1 << 1,
    SyncRequested = 1 << 2,
    NeedsSort = 1 << 3,
}

let flushFlags = 0;
let flushIterations = 0;

/**
 * Global version counter - increments on every signal/state write
 * Used for fast-path: if globalVersion hasn't changed since last read, skip all checks
 */
export let globalVersion = 1;

export const batched: ReactiveNode[] = [];

let lastAddedId = 0;

// Computation tracking state
export let currentComputing: ReactiveNode | undefined;
export let tracked = true;

/**
 * Add an effect to the batched set
 * PUSH PHASE: Part of effect scheduling during dirty propagation
 * Caller must check Flag.NEEDS_WORK before calling to avoid duplicates
 */
export const batchedAdd = (node: ReactiveNode): void => {
    const nodeId = node.$_stamp;
    // Track if we're adding out of order
    if (nodeId < lastAddedId) {
        flushFlags |= FlushFlag.NeedsSort;
    }
    lastAddedId = nodeId;
    batched.push(node);
};

/** Enqueue a new effect, whose creation ID is already the highest in the batch. */
export const batchedAddNew = (node: ReactiveNode, effectId: number): void => {
    lastAddedId = effectId;
    batched.push(node);
};

/**
 * Unwraps a proxied value to get the underlying object
 * (Utility - not specific to push/pull phases)
 */
export const unwrapValue = <T>(value: T): T =>
    (value !== null &&
        (typeof value === 'object' || typeof value === 'function') &&
        ((value as unknown as Record<symbol, unknown>)[unwrap] as T)) ||
    value;

/**
 * Make a computed live - register it with all its sources
 * Called when a live consumer starts reading this computed
 * PUSH PHASE: Enables push notifications to flow through this node
 */
export const makeLive = (node: ReactiveNode): void => {
    // Validate missed notifications while polling is still enabled. The caller's
    // read will rethrow any cached error after its dependency is fully registered.
    if ((node.$_flags & (Flag.DIRTY | Flag.CHECK | Flag.COMPUTING)) === 0 && node.$_stamp !== globalVersion) {
        const prevTracked = tracked;
        tracked = false;
        try {
            computedRead(node);
        } catch {
            // A property getter can throw before the computed caches its error.
            // Do not let promotion turn that failed validation into a cache hit.
            if (node.$_stamp !== globalVersion) node.$_flags |= Flag.DIRTY;
        } finally {
            tracked = prevTracked;
        }
    }
    // Validation can invoke a getter that drops the last subscriber.
    if (node.$_deps.$_first === undefined) return;
    node.$_flags |= Flag.LIVE;
    for (let link = node.$_sources; link !== undefined; link = link.$_nextDep) {
        if (link.$_subscription === undefined) {
            attachSource(link);
            // A reentrant getter can discard this entry and the rest of the old list.
            if (link.$_subscription === undefined) break;
        }
    }
};

/** Attach a live observation to its source's subscriber list (or share an existing subscription). */
const attachSource = (entry: SourceLink): void => {
    const consumer = entry.$_consumer;
    const source = entry.$_source;
    let subscriptions = consumer.$_subscriptions;
    let link: SourceLink | undefined;

    if (subscriptions !== undefined) {
        link = subscriptions.get(source);
    } else {
        let count = 0;
        for (let previous = consumer.$_sources; previous !== entry && previous !== undefined; previous = previous.$_nextDep) {
            if (previous.$_source === source && previous.$_subscription !== undefined) {
                link = previous.$_subscription;
                break;
            }
            ++count;
        }
        if (link === undefined && count >= subscriptionIndexThreshold) {
            subscriptions = consumer.$_subscriptions = new Map();
            for (let previous = consumer.$_sources; previous !== entry && previous !== undefined; previous = previous.$_nextDep) {
                if (previous.$_subscription !== undefined) {
                    subscriptions.set(previous.$_source, previous.$_subscription);
                }
            }
        }
    }

    if (link !== undefined) {
        ++link.$_observations;
        entry.$_subscription = link;
        return;
    }

    const direct = source.$_getter !== undefined;
    let deps: SourceDeps;
    if (direct) {
        deps = source;
    } else {
        deps = source.$_deps;
        if (deps === EMPTY_DEPS) {
            deps = source.$_deps = new SourceDeps(noopGetter);
        }
    }

    const previous = deps.$_last;
    entry.$_subscription = entry;
    entry.$_observations = 1;
    entry.$_prevSub = previous;
    subscriptions?.set(source, entry);
    if (previous === undefined) {
        deps.$_first = entry;
    } else {
        previous.$_nextSub = entry;
    }
    deps.$_last = entry;

    if (!direct && (source.$_flags & Flag.LIVE) === 0) {
        makeLive(source);
    }
};

const detachSource = (entry: SourceLink): void => {
    const link = entry.$_subscription;
    if (link === undefined) return;
    entry.$_subscription = undefined;
    if (--link.$_observations !== 0) return;

    const source = entry.$_source;
    entry.$_consumer.$_subscriptions?.delete(source);
    const direct = source.$_getter !== undefined;
    const deps = direct ? source : source.$_deps;
    const { $_prevSub: previous, $_nextSub: next } = link;
    if (previous === undefined) {
        deps.$_first = next;
    } else {
        previous.$_nextSub = next;
    }
    if (next === undefined) {
        deps.$_last = previous;
    } else {
        next.$_prevSub = previous;
    }
    link.$_prevSub = link.$_nextSub = undefined;

    if (!direct && (source.$_flags & Flag.LIVE) !== 0 && deps.$_first === undefined) {
        makeNonLive(source);
    }
};

const detachSources = (link: SourceLink | undefined): void => {
    for (; link !== undefined; link = link.$_nextDep) {
        detachSource(link);
    }
};

/** Detach push subscriptions while retaining observations for polling. */
export const makeNonLive = (node: ReactiveNode): void => {
    node.$_flags &= ~Flag.LIVE;
    node.$_subscriptions = undefined;
    detachSources(node.$_sources);
};

/** Discard observations after the retained prefix, or all observations if omitted. */
export const clearSources = (node: ReactiveNode, retained?: SourceLink): void => {
    const first = retained === undefined ? node.$_sources : retained.$_nextDep;
    if (retained === undefined) {
        node.$_sources = undefined;
        node.$_sourceCursor = undefined;
        node.$_subscriptions = undefined;
    } else {
        retained.$_nextDep = undefined;
    }
    if (first !== undefined && (node.$_flags & (Flag.EFFECT | Flag.LIVE)) !== 0) {
        detachSources(first);
    }
};

const compareEffectOrder = (a: ReactiveNode, b: ReactiveNode): number => a.$_stamp - b.$_stamp;

/**
 * Run pending effects without waiting for the scheduler.
 * A call during an active flush requests another pass after the current batch.
 */
export const flushEffects = (): void => {
    if ((flushFlags & FlushFlag.Flushing) !== 0) {
        flushFlags |= FlushFlag.SyncRequested;
        return;
    }

    do {
        const batchFlags = flushFlags;
        const len = batched.length;
        const nodes = batched.slice();

        flushFlags = FlushFlag.Flushing;
        batched.length = 0;
        lastAddedId = 0;

        if (flushIterations >= maxFlushIterations && len !== 0) {
            for (let i = 0; i < len; ++i) {
                // Dropped effects must be able to queue again on a later write.
                (nodes[i] as ReactiveNode).$_flags &= ~(Flag.DIRTY | Flag.CHECK);
            }
            console.error(new Error('Maximum effect flush iterations exceeded.'));
            break;
        }
        ++flushIterations;

        if ((batchFlags & FlushFlag.NeedsSort) !== 0) {
            nodes.sort(compareEffectOrder);
        }

        for (let i = 0; i < len; ++i) {
            try {
                (nodes[i] as ReactiveNode).$_fn();
            } catch (e) {
                console.error(e);
            }
        }
    } while ((flushFlags & FlushFlag.SyncRequested) !== 0);

    flushFlags &= ~FlushFlag.Flushing;
    // A deferred follow-up batch is still part of the same drain.
    if (batched.length === 0) {
        flushIterations = 0;
    }
};

/**
 * Schedule flush via scheduler (default: microtask)
 * PUSH PHASE: Schedules the transition from push to pull phase
 */
export const scheduleFlush = (): void => {
    if ((flushFlags & FlushFlag.Scheduled) === 0 && batched.length !== 0) {
        flushFlags |= FlushFlag.Scheduled;
        scheduler(flushEffects);
    }
};

/**
 * Track a direct source observation for the current computation
 * Uses liveness tracking - only live consumers register with sources
 * PULL PHASE: Records dependencies during computation for future invalidation
 */
export const trackStateDependency = <T>(deps: SourceDeps, cachedValue: T): void => {
    trackSource(currentComputing as ReactiveNode, deps, deps.$_version, cachedValue);
};

/**
 * Mark a node as needing check (eager propagation with equality cutoff)
 * PUSH PHASE: Eagerly propagates CHECK flag up the dependency graph
 */
export const markNeedsCheck = (node: ReactiveNode): void => {
    const flags = node.$_flags;
    // Fast path: skip if already computing, dirty, or marked CHECK
    // (COMPUTING | DIRTY | CHECK) (bits 0, 1, 2)
    if ((flags & (Flag.COMPUTING | Flag.DIRTY | Flag.CHECK)) !== 0) {
        // Exception: computing effect that's not dirty yet needs to be marked dirty
        // Uses combined mask: (flags & 13) === 12 means COMPUTING + EFFECT set, DIRTY not set
        if ((flags & (Flag.COMPUTING | Flag.EFFECT | Flag.DIRTY)) === (Flag.COMPUTING | Flag.EFFECT)) {
            node.$_flags = flags | Flag.DIRTY;
            batchedAdd(node);
        }
        return;
    }
    // Not skipped: set CHECK and propagate to dependents
    node.$_flags = flags | Flag.CHECK;
    if ((flags & Flag.EFFECT) !== 0) {
        batchedAdd(node);
    } else {
        for (let link = node.$_deps.$_first; link !== undefined; link = link.$_nextSub) {
            markNeedsCheck(link.$_consumer);
        }
    }
};

/**
 * Mark all live subscribers as needing check
 * PUSH PHASE: Entry point for push propagation when a source value changes
 */
export const markDependents = (deps: SourceDeps, schedule = true): void => {
    ++globalVersion;
    // Increment deps version for non-live computed polling
    ++deps.$_version;
    for (let link = deps.$_first; link !== undefined; link = link.$_nextSub) {
        markNeedsCheck(link.$_consumer);
    }
    // A synchronous scheduler must not run effects halfway through propagation.
    if (schedule) scheduleFlush();
};

/**
 * Enter dependency tracking and return the previous computation.
 * Callers save `tracked` separately so no context object is needed.
 */
export const startTracking = (node: ReactiveNode): ReactiveNode | undefined => {
    // Clear the work flags and recalculate the computed-source flag during this run.
    node.$_flags = (node.$_flags & ~(Flag.DIRTY | Flag.CHECK | Flag.HAS_COMPUTED_SOURCE)) | Flag.COMPUTING;
    node.$_sourceCursor = undefined;

    const prev = currentComputing;
    currentComputing = node;
    tracked = true;
    return prev;
};

/** Restore dependency tracking and finalize the sources collected by this run. */
export const endTracking = (node: ReactiveNode, prev: ReactiveNode | undefined, prevTracked: boolean): void => {
    currentComputing = prev;
    tracked = prevTracked;
    const retained = node.$_sourceCursor;
    const stale = retained === undefined ? node.$_sources : retained.$_nextDep;
    // biome-ignore lint/suspicious/noAssignInExpressions: optimization
    if (((node.$_flags &= ~Flag.COMPUTING) & Flag.HAS_COMPUTED_SOURCE) !== 0) {
        for (let link = node.$_sources; link !== stale; link = (link as SourceLink).$_nextDep) {
            const source = (link as SourceLink).$_source;
            if (source.$_getter === undefined) (link as SourceLink).$_version = source.$_version;
        }
    }
    if (stale !== undefined) clearSources(node, retained);
};

/**
 * Execute a callback without tracking any reactive dependencies
 * Useful when reading signals/state without creating a dependency relationship
 * PULL PHASE: Temporarily disables dependency tracking during pull
 */
export const untracked = <T>(callback: () => T): T => {
    const prevTracked = tracked;
    tracked = false;
    try {
        return callback();
    } finally {
        tracked = prevTracked;
    }
};

/**
 * Check if any state/signal or computed sources have changed or errored.
 * Used by CHECK path optimization in computed and effect.
 * PULL PHASE: Verifies if sources actually changed before recomputing (equality cutoff)
 *
 * State/signal sources use notification versions, preserving explicit invalidation
 * even when the current value equals the previously observed value.
 *
 * @param sources - First source observation
 * @returns true if sources changed, false if unchanged
 */
export const checkSources = (sources: SourceLink | undefined, poll = false): boolean => {
    const startVersion = globalVersion;
    const prevTracked = tracked;
    tracked = false;
    try {
        for (let sourceEntry = sources; sourceEntry !== undefined; sourceEntry = sourceEntry.$_nextDep) {
            const source = sourceEntry.$_source;
            if (source.$_getter !== undefined) {
                const currentDepsVersion = source.$_version;
                if (sourceEntry.$_version !== currentDepsVersion) {
                    if (poll) {
                        const storedValue = sourceEntry.$_storedValue;
                        const storedType = typeof storedValue;
                        if (
                            (storedValue === null || (storedType !== 'object' && storedType !== 'function')) &&
                            Object.is(source.$_getter(), storedValue)
                        ) {
                            sourceEntry.$_version = currentDepsVersion;
                            continue;
                        }
                    }
                    return true;
                }
            } else {
                // Access source to trigger its recomputation if needed
                try {
                    computedRead(source);
                } catch {
                    // Error counts as changed - caller will recompute and may handle differently
                    return true;
                }
                // Check if source version changed (meaning its value changed)
                // Early exit - endTracking will update all versions after recomputation
                if (sourceEntry.$_version !== source.$_version) {
                    return true;
                }
            }
        }
        // Pulling a later computed may have changed a source already checked above.
        return !poll && startVersion !== globalVersion;
    } finally {
        tracked = prevTracked;
    }
};
