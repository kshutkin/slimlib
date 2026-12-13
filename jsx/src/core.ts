import { DEV } from 'esm-env';

import { activeScope, disposeScopeChildren, effect, registerScopeCleanup, scope, signal, untracked } from '@slimlib/store';

import type { ScopeParent, Signal } from '@slimlib/store';
import type { Child, Component, ElementType, Primitive, Props } from './types';

/**
 * Fragment is a no-op component that simply returns its children.
 * No special-case in the renderer; treated as any other component.
 */
export const Fragment: Component<{ children?: Child }> = props => props.children;

// Keep refs and listeners with the render, binding, or row that created them.
let currentOwner: ScopeParent | undefined;

/**
 * Module-level current XML namespace. When set, `createElementArray` uses
 * `createElementNS` instead of `createElement`. Toggled by the opt-in `svg()` /
 * `html()` factory wrappers; `undefined` means the default HTML path.
 */
let currentNamespace: string | undefined;

// Customized built-ins share a tag name with their native element but can override its setters.
const setterCache = new WeakMap<object, Map<string, boolean>>();

const hasSetter = (prototype: object, key: string): boolean => {
    let cache = setterCache.get(prototype);
    const cached = cache?.get(key);
    if (cached !== undefined) return cached;

    let cursor: object | null = prototype;
    while (cursor !== null && cursor !== Object.prototype) {
        const desc = Object.getOwnPropertyDescriptor(cursor, key);
        if (desc !== undefined) {
            const writable = desc.set !== undefined;
            if (cache === undefined) {
                cache = new Map();
                setterCache.set(prototype, cache);
            }
            cache.set(key, writable);
            return writable;
        }
        cursor = Object.getPrototypeOf(cursor);
    }
    // Do not cache "no descriptor anywhere" — element may be a custom element
    // that hasn't been upgraded yet; later upgrades add IDL setters to the proto.
    return false;
};

const applyAttribute = (element: Element, key: string, value: unknown): void => {
    if (value === false || value == null) {
        element.removeAttribute(key);
    } else {
        element.setAttribute(key, value === true ? '' : '' + value);
    }
};

/**
 * Return the element prototype only for an inferred setter. Explicit
 * `prop:` and `attr:` keys still need their prefixes stripped on each write.
 */
const applyProperty = (element: Element, key: string, value: unknown): object | undefined => {
    if (key[4] === ':') {
        const prefix = key.slice(0, 4);
        const k = key.slice(5);
        if (prefix === 'prop') {
            (element as unknown as Record<string, unknown>)[k] = value;
            return;
        }
        if (prefix === 'attr') {
            applyAttribute(element, k, value);
            return;
        }
    }
    const prototype = Object.getPrototypeOf(element);
    if (hasSetter(prototype, key)) {
        (element as unknown as Record<string, unknown>)[key] = value;
        return prototype;
    }
    applyAttribute(element, key, value);
};

/**
 * Set a prop, wiring up reactivity when value is a function.
 */
const setProperty = (element: Element, key: string, value: unknown): void => {
    if (key.startsWith('on:')) {
        const eventName = key.slice(3);
        if (typeof value === 'function') {
            const listener = value as EventListener;
            element.addEventListener(eventName, listener);
            registerScopeCleanup(currentOwner, () => element.removeEventListener(eventName, listener));
        }
    } else if (key === 'ref') {
        if (typeof value === 'function') {
            const refFn = value as (e: Element | null) => void;
            refFn(element);
            registerScopeCleanup(currentOwner, () => refFn(null));
        }
    } else if (typeof value === 'function') {
        const reactive = value as () => unknown;
        // A custom element upgrade can add a setter or shadow an inherited one.
        let setterPrototype: object | undefined;
        // effect() auto-registers with the active store scope.
        // EAGER (1): first run must apply the property synchronously during
        // render() so the DOM is fully populated before render() returns.
        effect(() => {
            const next = reactive();
            if (setterPrototype !== undefined && setterPrototype === Object.getPrototypeOf(element)) {
                (element as unknown as Record<string, unknown>)[key] = next;
            } else {
                setterPrototype = applyProperty(element, key, next);
            }
        }, 1);
    } else {
        applyProperty(element, key, value);
    }
};

/**
 * Append a Child into a parent Node, creating reactive bindings as needed.
 */
const appendChild = (parent: Node, child: Child): void => {
    if (child instanceof Node) {
        parent.appendChild(child);
    } else if (typeof child === 'string') {
        parent.appendChild(document.createTextNode(child));
    } else if (typeof child === 'function') {
        const start = document.createComment('');
        const end = document.createComment('');
        parent.appendChild(start);
        parent.appendChild(end);
        let owner: ScopeParent | undefined;
        const disposeSubtree = (): void => disposeScopeChildren(owner);
        // Fast path: when the function-child resolves to a primitive we keep a
        // single Text node across re-runs and mutate `.data` in place instead
        // of paying for removeChild + createTextNode + insertBefore.
        let textNode: Text | null = null;
        effect(() => {
            const previous = currentOwner;
            owner = currentOwner = activeScope;
            let keepSubtree = false;
            try {
                const value = (child as () => Child)();
                currentOwner = previous;
                const isPrimitive =
                    value != null && value !== false && value !== true && typeof value !== 'object' && typeof value !== 'function';
                // The fragment may have been inserted into a different container.
                const liveParent = rangeParent(start, end);
                if (liveParent === null) {
                    textNode = null;
                    return;
                }
                if (isPrimitive && textNode !== null) {
                    // Text fast path: reuse existing node, no DOM thrash.
                    const str = '' + value;
                    if (textNode.data !== str) textNode.data = str;
                    return;
                }
                // The binding already disposed its previous children before this run.
                removeNodesUntil(liveParent, start.nextSibling, end);
                if (!isOwnedRange(start, end, liveParent)) {
                    textNode = null;
                    return;
                }
                if (isPrimitive) {
                    textNode = document.createTextNode('' + (value as Primitive));
                    liveParent.insertBefore(textNode, end);
                    return;
                }
                textNode = null;
                // Returned functions can register more work during insertion.
                currentOwner = owner;
                insertBefore(liveParent, value, end);
                keepSubtree = true;
                return disposeSubtree;
            } finally {
                currentOwner = previous;
                if (!keepSubtree) disposeSubtree();
            }
        }, 1);
    } else if (Array.isArray(child)) {
        const length = child.length;
        appendChildren(parent, child, length);
    } else if (child != null && child !== false && child !== true) {
        parent.appendChild(document.createTextNode('' + (child as Primitive)));
    }
};

const rangeParent = (start: Node, end: Node): Node | null => {
    const parent = start.parentNode;
    return parent !== null && end.parentNode === parent ? parent : null;
};

const isOwnedRange = (start: Node, end: Node, parent: Node): boolean => start.parentNode === parent && end.parentNode === parent;

const removeNodesUntil = (parent: Node, node: Node | null, stop: Node | null): void => {
    while (node !== null && node !== stop) {
        const next = node.nextSibling;
        parent.removeChild(node);
        node = next;
    }
};

/**
 * Insert a Child immediately before `anchor`.
 */
const insertBefore = (parent: Node, child: Child, anchor: Node): void => {
    if (child == null || child === false || child === true) {
        // skip
    } else if (Array.isArray(child)) {
        const length = child.length;
        for (let i = 0; i < length; ++i) {
            insertBefore(parent, child[i] as Child, anchor);
        }
    } else if (child instanceof Node) {
        parent.insertBefore(child, anchor);
    } else if (typeof child === 'function') {
        // Unwrap returned functions inside the caller's subtree scope and cleanup
        // context. The outer effect owns reactivity for this slot.
        insertBefore(parent, (child as () => Child)(), anchor);
    } else {
        parent.insertBefore(document.createTextNode('' + (child as Primitive)), anchor);
    }
};

/**
 * Internal: build a Node from an already-arrayed children list. Shared by both
 * the public varargs `createElement` and the JSX automatic-runtime entry points
 * (`jsx` / `jsxs`) to avoid the array → spread → rest → array roundtrip.
 */
export const createElementArray = <P extends Props>(type: ElementType<P>, props: P | null, children: readonly Child[]): Node => {
    const childrenLength = children.length;
    if (typeof type === 'function') {
        // Inject children into props only when present; avoid spread allocation otherwise.
        const compProps: Props =
            childrenLength === 0
                ? ((props ?? {}) as Props)
                : ({
                      ...(props as Props),
                      children: childrenLength === 1 ? children[0] : children,
                  } as Props);
        const result = (type as Component<Props>)(compProps);
        // Fast path: component returned a single Node — no fragment wrapping needed.
        if (result instanceof Node) {
            return result;
        }
        // Fallback for primitives / arrays / function-children: wrap in a fragment.
        const fragment = document.createDocumentFragment();
        appendChild(fragment, result);
        return fragment;
    }
    const isProp = currentNamespace === undefined ? props?.is : undefined;
    const element =
        currentNamespace !== undefined
            ? document.createElementNS(currentNamespace, type)
            : typeof isProp === 'string'
              ? document.createElement(type, { is: isProp })
              : document.createElement(type);
    for (const key in props) {
        setProperty(element, key, (props as Record<string, unknown>)[key]);
    }
    appendChildren(element, children, childrenLength);
    return element;
};

const appendChildren = (parent: Node, children: readonly Child[], length: number): void => {
    for (let i = 0; i < length; ++i) {
        appendChild(parent, children[i] as Child);
    }
};

/**
 * Build a Node for a JSX element (classic varargs signature).
 */
export const createElement = <P extends Props>(type: ElementType<P>, props: P | null, ...children: Child[]): Node =>
    createElementArray(type, props, children);

/**
 * Opt-in factory: run `fn` with the SVG namespace active so any JSX elements
 * created inside use `createElementNS`. Nesting safe (restores previous ns).
 */
export const svg = <T>(fn: () => T): T => {
    const prev = currentNamespace;
    currentNamespace = 'http://www.w3.org/2000/svg';
    try {
        return fn();
    } finally {
        currentNamespace = prev;
    }
};

/**
 * Inverse of `svg()`: forces the HTML namespace (used inside `<foreignObject>`).
 */
export const html = <T>(fn: () => T): T => {
    const prev = currentNamespace;
    currentNamespace = undefined;
    try {
        return fn();
    } finally {
        currentNamespace = prev;
    }
};

/**
 * Mount JSX into `container`. The first argument must be a function that produces
 * the JSX tree — this ensures reactive bindings are created inside the render scope
 * so they can be torn down on dispose. Returns a dispose function.
 *
 * Bindings populate the DOM eagerly. Later updates use the store scheduler.
 *
 * The returned dispose function tears down reactive bindings and removes the
 * DOM range inserted by this render call.
 *
 * Usage: `render(() => <App />, document.body)`
 */
export const render = (factory: () => Child, container: Element | DocumentFragment): (() => void) => {
    return scope(onDispose => {
        const previous = currentOwner;
        currentOwner = activeScope;
        try {
            const root = createElementArray(factory, null, []);
            if (root instanceof DocumentFragment) {
                const start = root.firstChild;
                const end = root.lastChild;
                container.appendChild(root);
                if (start !== null && end !== null) {
                    onDispose(() => {
                        const parent = rangeParent(start, end);
                        if (parent !== null) removeNodesUntil(parent, start, end.nextSibling);
                    });
                }
            } else {
                container.appendChild(root);
                onDispose(() => root.parentNode?.removeChild(root));
            }
        } finally {
            currentOwner = previous;
        }
    });
};

type Entry<T> = {
    $_key: string | number;
    $_node: Node;
    $_item: T;
    $_index: number;
    $_itemSignal: Signal<T>;
    $_indexSignal: Signal<number> | null;
    $_dispose: () => void;
};

/**
 * Keyed list renderer.
 *
 *   <ul>
 *     {forEach(
 *         () => items(),
 *         (item) => item.id,
 *         (item, index) => <li>{() => item().name}</li>,
 *     )}
 *   </ul>
 *
 * - `each` is read inside an effect; the list reconciles on every change.
 * - `key` must be unique per row and return the same key for the same item
 *   (`Object.is`) and index. Unchanged slots skip `key`. Replace the item
 *   object when changing a field used by `key`.
 * - `body` is called ONCE per item per lifetime; it receives reactive getters
 *   `item()` / `index()` whose values update in place on reorder / value swap.
 *   `index()` lazily allocates its backing signal on first call.
 * - `body` must return a single DOM Node (typically a JSX element).
 *
 * The returned DocumentFragment carries two comment anchors; the effect
 * inserts / moves / removes item nodes between them. The list effect owns the
 * per-item scopes, so they tear down on item removal or when the effect stops.
 */
export const forEach = <T>(
    each: () => readonly T[],
    key: (item: T, index: number) => string | number,
    body: (item: () => T, index: () => number) => Child
): DocumentFragment => {
    const fragment = document.createDocumentFragment();
    const start = document.createComment('');
    const end = document.createComment('');
    fragment.appendChild(start);
    fragment.appendChild(end);

    const byKey = new Map<string | number, Entry<T>>();
    let previousEntries: Entry<T>[] = [];

    const reset = (): void => {
        for (const entry of byKey.values()) entry.$_dispose();
        byKey.clear();
        previousEntries = [];
    };

    effect(() => {
        const array = each();
        const length = array.length;
        if (length === 0 && byKey.size === 0) return;
        const parent = rangeParent(start, end);
        if (parent === null) {
            reset();
            return;
        }
        // A previous key or body callback may have thrown after adding rows
        // to the map but before committing the new order. Include them in cleanup.
        if (byKey.size !== previousEntries.length) previousEntries = Array.from(byKey.values());
        const newEntries: Entry<T>[] = new Array(length);

        // Reconciliation runs untracked so that signal reads performed by `body`
        // during item construction (and by per-item function-child effects when
        // they first wire up under the outer effect's stack) don't accidentally
        // subscribe the outer effect to per-item signals. Otherwise updating an
        // item via `itemSig.set` from within this run would re-schedule the
        // outer effect — triggering the store's cycle guard.
        untracked(() => {
            for (let i = 0; i < length; ++i) {
                const item = array[i] as T;
                const prev = previousEntries[i];
                // A failed update can leave a row's cached index ahead of the committed order.
                if (prev !== undefined && Object.is(prev.$_item, item) && prev.$_index === i) {
                    newEntries[i] = prev;
                    continue;
                }
                const k = key(item, i);
                const existing = byKey.get(k);
                if (existing !== undefined) {
                    // Cached fields short-circuit the signal getter calls.
                    if (!Object.is(existing.$_item, item)) {
                        existing.$_item = item;
                        existing.$_itemSignal.set(item);
                    }
                    if (existing.$_index !== i) {
                        existing.$_index = i;
                        if (existing.$_indexSignal !== null) {
                            existing.$_indexSignal.set(i);
                        }
                    }
                    newEntries[i] = existing;
                } else {
                    const itemSignal = signal(item);
                    const rowScope = scope();
                    const newEntry: Entry<T> = {
                        $_key: k,
                        $_node: null as unknown as Node,
                        $_item: item,
                        $_index: i,
                        $_itemSignal: itemSignal,
                        $_indexSignal: null,
                        $_dispose: rowScope,
                    };
                    // biome-ignore lint/suspicious/noAssignInExpressions: call the lazily initialized signal without reading the field twice.
                    const indexFn = () => (newEntry.$_indexSignal ??= signal(newEntry.$_index))();
                    try {
                        rowScope(() => {
                            const previous = currentOwner;
                            currentOwner = rowScope;
                            try {
                                const built = body(itemSignal, indexFn);
                                if (DEV && !(built instanceof Node)) {
                                    throw new Error('forEach: body must return a single Node');
                                }
                                newEntry.$_node = built as Node;
                            } finally {
                                currentOwner = previous;
                            }
                        });
                    } catch (error) {
                        // Failed rows never reach byKey, so reconciliation cannot dispose them.
                        rowScope();
                        throw error;
                    }
                    byKey.set(k, newEntry);
                    newEntries[i] = newEntry;
                }
            }
        });

        // biome-ignore lint/suspicious/noConfusingLabels: expected
        reconcile: {
            // With unique keys the map is larger than the list only when rows vanished.
            // Visit them in previous list order. Surviving entries point at their new slot.
            if (byKey.size !== length) {
                for (const entry of previousEntries) {
                    if (newEntries[entry.$_index] === entry) continue;
                    byKey.delete(entry.$_key);
                    entry.$_dispose();
                    if (entry.$_node.parentNode === parent) {
                        parent.removeChild(entry.$_node);
                    }
                    if (!isOwnedRange(start, end, parent)) {
                        break reconcile;
                    }
                }
            }

            // Reorder + insert. Trim already-correct head/tail, then walk the
            // remaining middle in reverse so each step's anchor (the node that
            // should follow `i`) is already in its final position.
            let firstUnplaced = 0;
            let lastUnplaced = length - 1;
            // Head trim: advance past entries already at the correct DOM slot.
            let headReference = start.nextSibling;
            while (firstUnplaced <= lastUnplaced && (newEntries[firstUnplaced] as Entry<T>).$_node === headReference) {
                headReference = (headReference as Node).nextSibling;
                ++firstUnplaced;
            }
            // Tail trim: retreat past entries already at the correct DOM slot.
            let tailReference: Node = end;
            while (lastUnplaced >= firstUnplaced) {
                const expected = tailReference.previousSibling;
                if ((newEntries[lastUnplaced] as Entry<T>).$_node !== expected) {
                    // Move a trailing row to the front before the reverse walk. Otherwise
                    // a swap or right rotation can move every intervening row.
                    if (lastUnplaced > firstUnplaced && expected === (newEntries[firstUnplaced] as Entry<T>).$_node) {
                        if (!isOwnedRange(start, end, parent)) break reconcile;
                        parent.insertBefore(expected, headReference);
                    }
                    break;
                }
                tailReference = expected as Node;
                --lastUnplaced;
            }
            let nextReference: Node = tailReference;
            // Check on entry and after inserts, which can run custom element callbacks.
            let checkOwnership = true;
            for (let i = lastUnplaced; i >= firstUnplaced; --i) {
                if (
                    checkOwnership &&
                    (!isOwnedRange(start, end, parent) || (nextReference !== end && nextReference.parentNode !== parent))
                ) {
                    break reconcile;
                }
                const node = (newEntries[i] as Entry<T>).$_node;
                checkOwnership = node.nextSibling !== nextReference;
                if (checkOwnership) parent.insertBefore(node, nextReference);
                nextReference = node;
            }
            if (isOwnedRange(start, end, parent)) {
                previousEntries = newEntries;
                return;
            }
        }

        reset();
    }, 1);

    return fragment;
};
