import { safeForEach } from './debug';
import { DisposerNode, drainDisposers, registerDisposer, unlinkDisposer } from './disposer-list';
import { activeScope, setActiveScope } from './globals';
import { parentSymbol, skipScopeRemoval, trackSymbol } from './symbols';
import type { OnDisposeCallback, Scope, ScopeCallback, ScopeParent } from './types';

/**
 * Creates a reactive scope for tracking effects
 * Effects created within a scope callback are automatically tracked and disposed together
 */
export const scope = (callback?: ScopeCallback, parent: Scope | undefined = activeScope): Scope => {
    const cleanups: Array<() => void> = [];

    /**
     * Register a cleanup function to run when scope is disposed
     */
    const onDispose: OnDisposeCallback = cleanup => {
        if (run[trackSymbol] !== undefined) cleanups.push(cleanup);
    };

    const run = ((cb?: ScopeCallback | symbol) => {
        const disposers = run[trackSymbol] as DisposerNode | undefined;
        if (!cb || cb === skipScopeRemoval) {
            if (disposers === undefined) return;

            // Close registration before draining the list in reverse registration order.
            run[trackSymbol] = undefined;
            registration = unlinkDisposer(registration, cb as symbol | undefined);
            drainDisposers(disposers);
            safeForEach(cleanups);

            return;
        }

        // Extend scope - silently ignore if disposed
        if (disposers === undefined) return run;

        // Run callback in this scope's context
        const prev = activeScope;
        setActiveScope(run);
        try {
            (cb as ScopeCallback)(onDispose);
        } finally {
            setActiveScope(prev);
        }
        return run;
    }) as Scope;

    run[trackSymbol] = new DisposerNode(run);
    run[parentSymbol] = parent;
    let registration = registerDisposer(parent, run);

    // Run initial callback if provided
    if (callback) {
        run(callback);
    }

    return run;
};

export const getParentScope = (scope: ScopeParent): ScopeParent | undefined => scope[parentSymbol] as ScopeParent | undefined;
