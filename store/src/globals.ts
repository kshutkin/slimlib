import { DEV } from 'esm-env';

import type { ScopeParent } from './types';

/**
 * Active owner for nested effects and scopes during a scope or effect callback.
 */
export let activeScope: ScopeParent | undefined;

/**
 * Set the active scope for effect tracking
 * Effects created outside of a scope() callback will be tracked to this scope
 * Pass undefined to clear the active scope
 */
export const setActiveScope = (scope: ScopeParent | undefined): void => {
    activeScope = scope;
};

/**
 * Scheduler function used to schedule effect execution
 * Defaults to queueMicrotask, can be replaced with setScheduler
 */
export let scheduler: (callback: () => void) => void = queueMicrotask;

/**
 * Set a custom scheduler function for effect execution
 */
export const setScheduler = (newScheduler: (callback: () => void) => void): void => {
    scheduler = newScheduler;
};

export let maxFlushIterations = 100;

/**
 * Set the maximum number of consecutive effect batches before the queue is cleared.
 * The limit includes follow-up batches executed by the scheduler.
 * The default is 100. Development builds validate that the limit is a positive safe integer.
 */
export const setMaxFlushIterations = (maxIterations: number): void => {
    if (DEV && (!Number.isSafeInteger(maxIterations) || maxIterations < 1)) {
        throw new RangeError('Maximum flush iterations must be a positive safe integer.');
    }
    maxFlushIterations = maxIterations;
};
