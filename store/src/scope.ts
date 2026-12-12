import { type DisposerList, drainDisposers, registerOwner, registerScopeCleanup, unlinkDisposer } from './disposer-list';
import { activeScope, setActiveScope } from './globals';
import { parentSymbol, skipScopeRemoval, trackSymbol } from './symbols';
import type { OnDisposeCallback, Scope, ScopeCallback, ScopeParent } from './types';

/**
 * Creates a reactive scope for tracking effects
 * Effects created within a scope callback are automatically tracked and disposed together
 */
export const scope = (callback?: ScopeCallback, parent?: Scope): Scope => {
    const onDispose: OnDisposeCallback = cleanup => registerScopeCleanup(run, cleanup);

    const run = ((cb?: ScopeCallback | symbol) => {
        const disposers = run[trackSymbol] as DisposerList | null | undefined;
        if (!cb || cb === skipScopeRemoval) {
            if (disposers === undefined) return;

            // Close registration before draining the list in reverse registration order.
            run[trackSymbol] = undefined;
            registration = unlinkDisposer(registration, cb as symbol | undefined);
            if (disposers !== null) drainDisposers(disposers);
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

    let registration = registerOwner(run, parent);

    // Run initial callback if provided
    if (callback) {
        run(callback);
    }

    return run;
};

export const getParentScope = (scope: ScopeParent): ScopeParent | undefined => scope[parentSymbol] as ScopeParent | undefined;
