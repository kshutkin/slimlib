import { DEV } from 'esm-env';

import type { Scope } from './types';

/**
 * Active scope for effect tracking
 * When set, effects created will be tracked to this scope
 * Can be set via setActiveScope() or automatically during scope() callbacks
 */
export let activeScope: Scope | undefined;

/**
 * Set the active scope for effect tracking
 * Effects created outside of a scope() callback will be tracked to this scope
 * Pass undefined to clear the active scope
 */
export const setActiveScope = (scope: Scope | undefined): void => {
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
