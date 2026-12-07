import {
    checkSources,
    clearSources,
    createNode,
    currentComputing,
    endTracking,
    globalVersion,
    startTracking,
    tracked,
    trackSource,
} from './core';
import { cycleMessage } from './debug';
import { Flag } from './flags';
import type { ReactiveNode, SourceLink } from './internal-types';
import type { Computed } from './types';

/**
 * Read function for computed nodes
 */
export function computedRead<T>(self: ReactiveNode): T {
    const consumer = currentComputing;
    let observation: SourceLink | undefined;
    let repeated: SourceLink | undefined;
    if (tracked && consumer !== undefined) {
        const previous = consumer.$_sourceCursor;
        const existing = previous === undefined ? consumer.$_sources : previous.$_nextDep;
        if (previous !== undefined && previous.$_source === self) {
            if (existing !== undefined && existing.$_source !== self) {
                // A later read can restore a computed from the discarded suffix.
                clearSources(consumer, previous, true);
            }
            repeated = previous;
        } else {
            if (existing !== undefined && existing.$_source === self) {
                consumer.$_sourceCursor = existing;
            } else {
                trackSource(consumer, self, 0, undefined);
            }
            observation = consumer.$_sourceCursor;
            consumer.$_flags |= Flag.HAS_COMPUTED_SOURCE;
        }
    }

    const flags = self.$_flags;
    const cacheHit =
        (flags & (Flag.DIRTY | Flag.CHECK | Flag.COMPUTING | Flag.HAS_ERROR | Flag.HAS_VALUE)) === Flag.HAS_VALUE &&
        (self.$_stamp === globalVersion || (flags & Flag.LIVE) !== 0);
    if (!cacheHit) refreshComputed(self);

    if (observation !== undefined) {
        observation.$_version = self.$_version;
    } else if (repeated !== undefined && repeated.$_version !== self.$_version) {
        // Refresh can dispose the consumer and clear its cursor.
        if ((consumer as ReactiveNode).$_sourceCursor === repeated) trackSource(consumer as ReactiveNode, self, self.$_version, undefined);
    }

    if (!cacheHit && (self.$_flags & Flag.HAS_ERROR) !== 0) throw self.$_value;
    return self.$_value as T;
}

/** Refresh a computed's cache without reading its value or tracking it. */
export function refreshComputed(self: ReactiveNode): void {
    const flags = self.$_flags;

    // Cycle detection: if this computed is already being computed, we have a cycle
    // This matches TC39 Signals proposal behavior: throw an error on cyclic reads
    if ((flags & Flag.COMPUTING) !== 0) {
        throw new Error(cycleMessage);
    }

    // ===== PULL PHASE: Check if cached value can be returned =====
    // Combined check: node has cached result and doesn't need work
    const hasCached = (flags & (Flag.HAS_VALUE | Flag.HAS_ERROR)) !== 0;

    if ((flags & (Flag.DIRTY | Flag.CHECK)) === 0 && hasCached) {
        // Fast-path: nothing has changed globally since last read, or live node is already valid.
        if (self.$_stamp === globalVersion || (flags & Flag.LIVE) !== 0) {
            return;
        }

        // Non-live nodes poll sources instead of receiving push notifications.
        if (!checkSources(self.$_sources, true)) {
            self.$_stamp = globalVersion;
            return;
        }
        self.$_flags = flags | Flag.DIRTY;
    } else if ((flags & (Flag.DIRTY | Flag.CHECK | Flag.HAS_COMPUTED_SOURCE)) === (Flag.CHECK | Flag.HAS_COMPUTED_SOURCE) && hasCached) {
        // ===== PULL PHASE: Verify CHECK state for live computeds =====
        // Live computeds receive CHECK via push - verify sources before recomputing
        if (!checkSources(self.$_sources)) {
            // Sources unchanged, clear CHECK flag and return cached value
            self.$_flags = flags & ~Flag.CHECK;
            self.$_stamp = globalVersion;
            return;
        }
    }

    // ===== PULL PHASE: Recompute value by pulling from sources =====
    const prevTracked = tracked;
    const prev = startTracking(self);
    try {
        const newValue = self.$_fn();

        // Check if value actually changed (common path: no error recovery)
        const changed = (flags & Flag.HAS_VALUE) === 0 || !(self.$_equals as (a: unknown, b: unknown) => boolean)(self.$_value, newValue);

        if (changed) {
            self.$_value = newValue;
            // Increment version to indicate value changed (for polling)
            ++self.$_version;
            self.$_flags = (self.$_flags | Flag.HAS_VALUE) & ~Flag.HAS_ERROR;
            // ===== PUSH PHASE (during pull): Mark CHECK-only dependents as DIRTY =====
            // When value changes during recomputation, upgrade dependent CHECK flags to DIRTY
            for (let link = self.$_deps.$_first; link !== undefined; link = link.$_nextSub) {
                const dep = link.$_consumer;
                const depFlags = dep.$_flags;
                if ((depFlags & (Flag.COMPUTING | Flag.DIRTY | Flag.CHECK)) === Flag.CHECK) {
                    dep.$_flags = depFlags | Flag.DIRTY;
                }
            }
        }
    } catch (e) {
        // Per TC39 Signals proposal: cache the error and mark as clean with error flag
        // The error will be rethrown on subsequent reads until a dependency changes
        // Reuse valueSymbol for error storage since a computed can't have both value and error
        // Increment version since the result changed (to error)
        ++self.$_version;
        self.$_value = e;
        self.$_flags = (self.$_flags & ~Flag.HAS_VALUE) | Flag.HAS_ERROR;
    } finally {
        self.$_stamp = globalVersion;
        endTracking(self, prev, prevTracked);
    }
}

/**
 * Creates a computed value that automatically tracks dependencies and caches results
 */
export const computed = <T>(getter: () => T, equals: (a: T, b: T) => boolean = Object.is): Computed<T> => {
    const node = createNode(Flag.DIRTY, 0, getter, equals as (a: unknown, b: unknown) => boolean);

    return () => computedRead(node);
};
