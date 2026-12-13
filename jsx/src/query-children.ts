import { activeScope, registerScopeCleanup, scope, signal } from '@slimlib/store';

import type { Signal } from '@slimlib/store';

export type QueryChildrenRoot = Element | DocumentFragment;

export type QueryChildrenOptions = MutationObserverInit;

export type QueryChildrenSignal<T extends Element = Element> = Signal<readonly T[]> & {
    ref: (root: QueryChildrenRoot | null) => void;
};

const defaultOptions: MutationObserverInit = {
    attributes: true,
    childList: true,
    subtree: true,
};

const sameElements = <T extends Element>(a: readonly T[], b: readonly T[]): boolean => {
    const length = a.length;
    if (length !== b.length) return false;
    for (let i = 0; i < length; ++i) {
        if (a[i] !== b[i]) return false;
    }
    return true;
};

const readMatches = <T extends Element>(root: QueryChildrenRoot, selector: string): readonly T[] =>
    Array.from(root.querySelectorAll<T>(selector));

export const queryChildren = <T extends Element = Element>(
    root: QueryChildrenRoot,
    selector: string,
    options: QueryChildrenOptions = defaultOptions
): Signal<readonly T[]> => {
    let previous = readMatches<T>(root, selector);
    const matches = signal(previous);
    const observer = new MutationObserver(() => {
        const next = readMatches<T>(root, selector);
        if (!sameElements(previous, next)) {
            previous = next;
            matches.set(next);
        }
    });
    observer.observe(root, options);
    registerScopeCleanup(activeScope, () => observer.disconnect());
    return matches;
};

export const queryChildrenRef = <T extends Element = Element>(
    selector: string,
    options: QueryChildrenOptions = defaultOptions
): QueryChildrenSignal<T> => {
    let previous: readonly T[] = [];
    const matches = signal(previous) as QueryChildrenSignal<T>;
    let root: QueryChildrenRoot | null = null;
    let observer: MutationObserver | null = null;
    let disposed = false;

    const publish = (next: readonly T[]): void => {
        if (sameElements(previous, next)) return;
        // A synchronous subscriber can replace the root or dispose the owner.
        previous = next;
        matches.set(next);
    };

    const clear = (): void => {
        observer?.disconnect();
        observer = null;
        root = null;
        publish([]);
    };

    matches.ref = nextRoot => {
        if (disposed || nextRoot === root) return;
        if (nextRoot === null) return clear();
        const next = readMatches<T>(nextRoot, selector);
        observer?.disconnect();
        // disconnect() drops pending records before clear() resets the root.
        observer ??= new MutationObserver(() => publish(readMatches<T>(root as QueryChildrenRoot, selector)));
        observer.observe(nextRoot, options);
        root = nextRoot;
        publish(next);
    };

    if (activeScope !== undefined) {
        scope(onDispose => {
            onDispose(() => {
                disposed = true;
                clear();
            });
        });
    }

    return matches;
};
