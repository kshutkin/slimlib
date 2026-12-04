/**
 * Internal types used for implementation - not part of public API
 */

import type { SourceDeps } from './core';
import type { skipScopeRemoval } from './symbols';

export type EffectDisposer = (flag?: typeof skipScopeRemoval) => void;

/** An ordered observation that can also be the source's live subscriber link. */
export type SourceLink = {
    // Stable source identity: the source metadata for a direct source, or the computed node.
    $_source: SourceDeps | ReactiveNode;
    $_node: ReactiveNode | undefined;
    $_consumer: ReactiveNode;
    $_version: number;
    // Direct source: observed value. Computed source: unused (undefined).
    $_storedValue: unknown;
    $_prevDep: SourceLink | undefined;
    $_nextDep: SourceLink | undefined;
    $_prevSub: SourceLink | undefined;
    $_nextSub: SourceLink | undefined;
    // Repeated observations point to the first live link for this source.
    $_subscription: SourceLink | undefined;
    $_observations: number;
};

/**
 * Base type for reactive nodes (computed and effect).
 * Uses $_ prefixed properties for minification.
 *
 * Both computed and effect nodes are plain objects and MUST initialize ALL
 * of these properties in the same order to ensure V8 hidden class monomorphism.
 * Property initialization order:
 *   $_sources, $_sourceCursor, $_deps, $_subscriptions, $_flags, $_skipped, $_version,
 *   $_value, $_stamp, $_fn, $_equals
 *
 * Several fields serve different purposes depending on node type:
 *   $_value  — Computed: cached value or thrown error. Effect: cleanup function.
 *   $_stamp  — Computed: last seen globalVersion (fast-path cache). Effect: creation order (scheduling).
 *   $_fn     — Computed: getter function. Effect: runner function.
 *   $_equals — Computed: equality comparator. Effect: Object.is (unused, for hidden class monomorphism).
 *   $_deps   — Shared empty list until the first live subscription. Effects always keep the empty list.
 *   $_subscriptions — Optional lookup by source for long live source lists.
 *   $_version — Computed: value change counter. Effect: 0 (unused).
 */
export type ReactiveNode = {
    $_sources: SourceLink | undefined;
    $_sourceCursor: SourceLink | undefined;
    $_deps: SourceDeps;
    $_subscriptions: Map<SourceLink['$_source'], SourceLink> | undefined;
    $_flags: number;
    $_skipped: number;
    $_version: number;
    $_value: unknown;
    $_stamp: number;
    $_fn: () => unknown;
    $_equals: ((a: unknown, b: unknown) => boolean) | undefined;
};
