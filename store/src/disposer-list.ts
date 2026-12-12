import { activeScope } from './globals';
import { parentSymbol, skipScopeRemoval, trackSymbol } from './symbols';
import type { DisposalOwner, EffectDisposer } from './internal-types';
import type { ScopeParent } from './types';

class DisposerNode {
    constructor(
        public readonly $_disposer: EffectDisposer,
        public $_next: DisposerNode = this,
        public $_previous: DisposerNode = this
    ) {}
}

// Only the list head can have callbacks. Children unlink individually, callbacks run together.
export type DisposerList = DisposerNode & { $_cleanups?: Array<() => void> };

const getList = (owner: ScopeParent | undefined): DisposerList | undefined => {
    if (owner == null) return;
    let head = owner[trackSymbol] as DisposerList | null | undefined;
    if (head === null) {
        head = new DisposerNode(owner as DisposalOwner);
        owner[trackSymbol] = head;
    }
    return head;
};

export const registerOwner = (owner: DisposalOwner, parent = activeScope): DisposerNode | undefined => {
    // null is an empty live owner. undefined closes registration permanently.
    owner[trackSymbol] = null;
    owner[parentSymbol] = parent;
    const head = getList(parent);
    if (head === undefined) return;
    const previous = head.$_previous;
    const node = new DisposerNode(owner, head, previous);
    previous.$_next = node;
    head.$_previous = node;
    return node;
};

/** @internal Register a cleanup after child disposal, in registration order. */
export const registerScopeCleanup = (owner: ScopeParent | undefined, cleanup: () => void): void => {
    const head = getList(owner);
    if (head !== undefined) {
        head.$_cleanups ??= [];
        head.$_cleanups.push(cleanup);
    }
};

/** @internal Dispose a binding's current children while keeping the binding alive. */
export const disposeScopeChildren = (owner: ScopeParent | undefined): void => {
    if (owner === undefined) return;
    const head = owner[trackSymbol] as DisposerList | null | undefined;
    if (head == null) return;

    // Let a disposer stop the owner or register new children without walking
    // this list again. Reuse the emptied head if the owner is still empty.
    owner[trackSymbol] = null;
    drainDisposers(head);
    if (owner[trackSymbol] === null) owner[trackSymbol] = head;
};

export const unlinkDisposer = (node: DisposerNode | undefined, flag?: symbol): undefined => {
    if (node && flag !== skipScopeRemoval) {
        node.$_previous.$_next = node.$_next;
        node.$_next.$_previous = node.$_previous;
    }
};

export const drainDisposers = (head: DisposerList): void => {
    // Read the previous link after cleanup, which can manually unlink a sibling.
    for (let node = head.$_previous; node !== head; node = node.$_previous) {
        try {
            node.$_disposer(skipScopeRemoval);
        } catch (e) {
            console.error(e);
        }
    }
    head.$_next = head.$_previous = head;
    const cleanups = head.$_cleanups;
    if (cleanups !== undefined) {
        const len = cleanups.length;
        for (let i = 0; i < len; ++i) {
            const cleanup = cleanups[i];
            try {
                cleanup?.();
            } catch (e) {
                console.error(e);
            }
        }
        cleanups.length = 0;
    }
};
