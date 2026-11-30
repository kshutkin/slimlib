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
import type { ReactiveNode, SourceEntry } from './internal-types';

/**
 * No-op getter used as default for DepsSet.$_getter to ensure all DepsSet
 * instances have the same field representation (function, never undefined).
 * This avoids V8 field representation deopts when some DepsSets have a getter
 * and others don't.
 */
/* v8 ignore next -- @preserve */
export const noopGetter = (): unknown => undefined;

/**
 * DepsSet extends Set with $_version and $_getter properties for dependency
 * tracking. Using a class ensures all instances share the same V8 hidden class,
 * avoiding hidden class transitions and field constness changes.
 *
 * IMPORTANT: $_getter always defaults to a no-op function (never undefined)
 * so that all DepsSet instances share the same V8 field representation.
 * This prevents "dependent field representation changed" deopts.
 */
export class DepsSet<T> extends Set<T> {
    $_version = 0;
    $_getter: () => unknown;
    constructor(getter: () => unknown) {
        super();
        this.$_getter = getter;
    }
}

// A computed gets its own set on its first live subscription. Effects keep this shared empty set.
export const EMPTY_DEPS = new DepsSet<ReactiveNode>(noopGetter);

/**
 * Factory for creating source entries (unified allocation site).
 *
 * Both state and computed source entries MUST be created through this single
 * factory to ensure they share the same V8 hidden class. Using separate
 * object literals in different functions creates different allocation sites,
 * causing V8 to assign different hidden classes and making all property
 * accesses on source entries polymorphic.
 *
 * @param source - Stable identity of this source: the DepsSet or the computed node
 * @param node - The source ReactiveNode (undefined for state/signal sources)
 * @param version - Initial version number
 * @param getter - Value getter (undefined for computed sources)
 * @param storedValue - Observed direct-source value (undefined for computed sources)
 */
export const createSourceEntry = (
    source: DepsSet<ReactiveNode> | ReactiveNode,
    node: ReactiveNode | undefined,
    version: number,
    getter: undefined | (() => unknown),
    storedValue: unknown
): SourceEntry => ({
    $_source: source,
    $_node: node,
    $_version: version,
    $_getter: getter,
    $_storedValue: storedValue,
});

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
 * Set the tracked state for dependency tracking (internal use only)
 */
export const setTracked = (value: boolean) => {
    tracked = value;
};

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

/**
 * Add a newly created effect to the batched set
 * Used during effect creation - new effects always have the highest ID
 * so we unconditionally update lastAddedId without checking order
 */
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
    node.$_flags |= Flag.LIVE;
    const nodeSources = node.$_sources;
    for (let i = 0, len = nodeSources.length; i < len; ++i) {
        const { $_source, $_node: sourceNode } = nodeSources[i] as SourceEntry;
        if (sourceNode === undefined) {
            ($_source as Set<ReactiveNode>).add(node);
        } else {
            addComputedDependent(sourceNode, node);
        }
    }
};

export const addComputedDependent = (source: ReactiveNode, consumer: ReactiveNode): void => {
    let deps = source.$_deps;
    if (deps === EMPTY_DEPS) {
        deps = source.$_deps = new DepsSet<ReactiveNode>(noopGetter);
    }
    deps.add(consumer);
    if ((source.$_flags & Flag.LIVE) === 0) {
        makeLive(source);
    }
};

const removeDependent = (source: SourceEntry, consumer: ReactiveNode): void => {
    const node = source.$_node;
    const deps = node === undefined ? (source.$_source as Set<ReactiveNode>) : node.$_deps;
    deps.delete(consumer);
    if (node !== undefined && (node.$_flags & (Flag.EFFECT | Flag.LIVE)) === Flag.LIVE && deps.size === 0) {
        makeNonLive(node);
    }
};

/**
 * Make a computed non-live - unregister it from all its sources
 * Called when all live consumers stop depending on this computed
 * PUSH PHASE: Disables push notifications through this node
 */
export const makeNonLive = (node: ReactiveNode): void => {
    node.$_flags &= ~Flag.LIVE;
    const nodeSources = node.$_sources;
    for (let i = 0, len = nodeSources.length; i < len; ++i) {
        removeDependent(nodeSources[i] as SourceEntry, node);
    }
};

/**
 * Clear sources for a node starting from a specific index
 * PULL PHASE: Cleanup during dependency tracking when sources change
 */
export const clearSources = (node: ReactiveNode, fromIndex = 0): void => {
    const nodeSources = node.$_sources;

    // Non-live computeds have no source registrations to remove.
    if ((node.$_flags & (Flag.EFFECT | Flag.LIVE)) === 0) {
        nodeSources.length = fromIndex;
        return;
    }

    for (let i = fromIndex, len = nodeSources.length; i < len; ++i) {
        const source = nodeSources[i] as SourceEntry;
        const identity = source.$_source;

        // A source can appear more than once in the retained part of the array.
        let retained = false;
        for (let j = 0; j < fromIndex && !retained; ++j) {
            retained = (nodeSources[j] as SourceEntry).$_source === identity;
        }

        if (!retained) {
            removeDependent(source, node);
        }
    }
    nodeSources.length = fromIndex;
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
        flushFlags = FlushFlag.Flushing;
        if (len === 0) break;

        // Separate the current batch from any work its effects queue.
        const nodes = batched.slice();
        batched.length = 0;
        lastAddedId = 0;

        if (flushIterations >= maxFlushIterations) {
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
 * Track a state/signal dependency between currentComputing and a deps Set
 * Uses liveness tracking - only live consumers register with sources
 * PULL PHASE: Records dependencies during computation for future invalidation
 */
export const trackStateDependency = <T>(deps: DepsSet<ReactiveNode>, cachedValue: T): void => {
    // Callers guarantee tracked && currentComputing are true

    const sourcesArray = (currentComputing as ReactiveNode).$_sources;
    const skipIndex = (currentComputing as ReactiveNode).$_skipped;
    const existing = sourcesArray[skipIndex];
    const noSource = existing === undefined;

    if (noSource || existing.$_source !== deps) {
        const previous = skipIndex === 0 ? undefined : sourcesArray[skipIndex - 1];
        // Detach the old suffix before a repeated read returns to user code.
        if (!noSource) {
            clearSources(currentComputing as ReactiveNode, skipIndex);
        }
        // Only coalesce identical observations; writes between reads must remain visible.
        if (
            previous !== undefined &&
            previous.$_source === deps &&
            previous.$_version === deps.$_version &&
            Object.is(previous.$_storedValue, cachedValue)
        ) {
            return;
        }
        // Track deps version, value getter, and last seen value for polling.
        // The getter is stable for the lifetime of the DepsSet, so source
        // entries can reuse it directly instead of receiving it per read.
        // Uses shared createSourceEntry factory for V8 hidden class monomorphism
        sourcesArray.push(createSourceEntry(deps, undefined, deps.$_version, deps.$_getter, cachedValue));

        // Only register with source if we're live
        if (((currentComputing as ReactiveNode).$_flags & (Flag.EFFECT | Flag.LIVE)) !== 0) {
            deps.add(currentComputing as ReactiveNode);
        }
    } else {
        // Same state source - update depsVersion and storedValue for accurate polling
        const entry = sourcesArray[skipIndex] as SourceEntry;
        entry.$_version = deps.$_version;
        entry.$_storedValue = cachedValue;
    }
    ++(currentComputing as ReactiveNode).$_skipped;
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
        for (const dep of node.$_deps) {
            markNeedsCheck(dep);
        }
    }
};

/**
 * Mark all dependents in a Set as needing check
 * PUSH PHASE: Entry point for push propagation when a source value changes
 */
export const markDependents = (deps: DepsSet<ReactiveNode>, schedule = true): void => {
    ++globalVersion;
    // Increment deps version for non-live computed polling
    ++deps.$_version;
    for (const dep of deps) {
        markNeedsCheck(dep);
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
    node.$_skipped = 0;

    const prev = currentComputing;
    currentComputing = node;
    tracked = true;
    return prev;
};

/** Restore dependency tracking and finalize the sources collected by this run. */
export const endTracking = (node: ReactiveNode, prev: ReactiveNode | undefined, prevTracked: boolean): void => {
    currentComputing = prev;
    tracked = prevTracked;
    // biome-ignore lint/suspicious/noAssignInExpressions: optimization
    const flags = (node.$_flags &= ~Flag.COMPUTING);
    const nodeSources = node.$_sources;
    const skipped = node.$_skipped;
    const nodeSourcesLength = nodeSources.length;
    // Only update versions if there are computed sources (state sources update inline)
    if ((flags & Flag.HAS_COMPUTED_SOURCE) !== 0) {
        const updateLen = Math.min(skipped, nodeSourcesLength);
        for (let i = 0; i < updateLen; ++i) {
            const entry = nodeSources[i] as SourceEntry;
            const entryNode = entry.$_node;
            if (entryNode !== undefined) {
                entry.$_version = entryNode.$_version;
            }
        }
    }
    // Clean up any excess sources that weren't reused
    if (nodeSourcesLength > skipped) {
        clearSources(node, skipped);
    }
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
 * @param sourcesArray - The sources to check
 * @returns true if sources changed, false if unchanged
 */
export const checkSources = (sourcesArray: SourceEntry[]): boolean => {
    const startVersion = globalVersion;
    const prevTracked = tracked;
    tracked = false;
    const len = sourcesArray.length;
    for (let i = 0; i < len; ++i) {
        const sourceEntry = sourcesArray[i] as SourceEntry;
        const sourceNode = sourceEntry.$_node;
        if (sourceNode === undefined) {
            if (sourceEntry.$_version !== (sourceEntry.$_source as DepsSet<ReactiveNode>).$_version) {
                tracked = prevTracked;
                return true;
            }
            continue;
        }
        // Access source to trigger its recomputation if needed
        try {
            computedRead(sourceNode);
        } catch {
            // Error counts as changed - caller will recompute and may handle differently
            tracked = prevTracked;
            return true;
        }
        // Check if source version changed (meaning its value changed)
        // Early exit - endTracking will update all versions after recomputation
        if (sourceEntry.$_version !== sourceNode.$_version) {
            tracked = prevTracked;
            return true;
        }
    }
    tracked = prevTracked;
    // Pulling a later computed may have changed a source already checked above.
    return startVersion !== globalVersion;
};
