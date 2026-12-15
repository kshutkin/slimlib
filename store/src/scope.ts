import { type DisposerList, drainDisposers, getList, initOwner, registerScopeCleanup, unlinkDisposer } from './disposer-list';
import { activeScope, setActiveScope } from './globals';
import { parentSymbol, skipScopeRemoval, trackSymbol } from './symbols';
import type { OnDisposeCallback, Scope, ScopeCallback, ScopeParent } from './types';

/**
 * Creates a reactive scope for tracking effects
 * Effects created within a scope callback are automatically tracked and disposed together
 */
export const scope = (callback?: ScopeCallback, parent?: Scope): Scope => {
    const owner = parent ?? activeScope;
    let head: DisposerList | undefined;
    if (owner !== undefined) {
        head = getList(owner);
        if (head === undefined) {
            // A closed child still has its own identity, parent link and chaining API.
            const closed = ((cb?: ScopeCallback) => (cb ? closed : undefined)) as Scope;
            closed[parentSymbol] = owner;
            return closed;
        }
    }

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

    let registration = initOwner(run, owner, head);
    if (callback) {
        run(callback);
    }

    return run;
};

export const getParentScope = (scope: ScopeParent): ScopeParent | undefined => scope[parentSymbol] as ScopeParent | undefined;
