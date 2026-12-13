import { activeScope } from './globals';
import { parentSymbol, skipScopeRemoval, trackSymbol } from './symbols';
import type { DisposalOwner, EffectDisposer } from './internal-types';
import type { EffectCleanup, ScopeParent } from './types';

class DisposerNode {
    constructor(
        public readonly $_disposer: EffectDisposer,
        public $_next: DisposerNode = this,
        public $_previous: DisposerNode = this
    ) {}
}

// Only list heads store callbacks. A single cleanup needs no array.
export class DisposerList extends DisposerNode {
    $_cleanups?: EffectCleanup | EffectCleanup[];
}

const getList = (owner: ScopeParent | undefined): DisposerList | undefined => {
    if (owner == null) return;
    let head = owner[trackSymbol] as DisposerList | null | undefined;
    if (head === null) {
        head = new DisposerList(owner as DisposalOwner);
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
        const current = head.$_cleanups;
        if (current === undefined) head.$_cleanups = cleanup;
        else if (typeof current === 'function') head.$_cleanups = [current, cleanup];
        else current.push(cleanup);
    }
};

/** @internal Dispose a binding's current children while keeping the binding alive. */
export const disposeScopeChildren = (owner: ScopeParent | undefined): void => {
    if (owner === undefined) return;
    const head = owner[trackSymbol] as DisposerList | null | undefined;
    if (head == null) return;

    // Detach before draining so new registrations get their own list.
    owner[trackSymbol] = null;
    drainDisposers(head);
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
    if (typeof cleanups === 'function') {
        head.$_cleanups = undefined;
        try {
            cleanups();
        } catch (e) {
            console.error(e);
        }
    } else if (cleanups !== undefined) {
        const len = cleanups.length;
        for (let i = 0; i < len; ++i) {
            const cleanup = cleanups[i] as EffectCleanup;
            try {
                cleanup();
            } catch (e) {
                console.error(e);
            }
        }
        cleanups.length = 0;
    }
};
