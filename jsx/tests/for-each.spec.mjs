import { afterEach, describe, expect, it, vi } from 'vitest';

import { effect, flushEffects, setScheduler, signal } from '@slimlib/store';

import { forEach } from '../src/for-each.ts';
import { createElement, render } from '../src/index.ts';

// Synchronous scheduler: effects run inline on creation/write. JSX itself no
// longer calls flushEffects() (full async-commit contract); tests opt into
// synchronous observation by installing a sync scheduler.
setScheduler(fn => fn());

let customElementId = 0;
const uniqueTag = baseName => `${baseName}-${++customElementId}`;

let mounted = [];
afterEach(() => {
    for (const d of mounted) d();
    mounted = [];
    document.body.innerHTML = '';
});

const mount = factory => {
    const dispose = render(factory, document.body);
    mounted.push(dispose);
    return dispose;
};

const liNodes = () => Array.from(document.querySelectorAll('li'));

const recordRemoval = (removed, item) => node => {
    if (node === null) removed.push(item());
};

describe('forEach — keyed list renderer', () => {
    it('1. initial render with 3 items', () => {
        const items = signal([
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' },
            { id: 'c', name: 'C' },
        ]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, () => item().name)
                )
            )
        );
        expect(liNodes().map(n => n.textContent)).toEqual(['A', 'B', 'C']);
    });

    it('2. append', () => {
        const items = signal([{ id: 'a', name: 'A' }]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, () => item().name)
                )
            )
        );
        items.set([
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' },
        ]);
        flushEffects();
        expect(liNodes().map(n => n.textContent)).toEqual(['A', 'B']);
    });

    it('skips key lookups only for items that stay in the same slot', () => {
        const a = { id: 'a', name: 'A' };
        const b = { id: 'b', name: 'B' };
        const c = { id: 'c', name: 'C' };
        const items = signal([a, b]);
        const key = vi.fn(item => item.id);
        mount(() => forEach(items, key, item => createElement('li', null, () => item().name)));
        const [first, second] = liNodes();

        key.mockClear();
        items.set([a, b, c]);
        expect(key.mock.calls).toEqual([[c, 2]]);

        const updated = { ...a, name: 'A2' };
        key.mockClear();
        items.set([updated, c, b]);
        expect(key.mock.calls).toEqual([
            [updated, 0],
            [c, 1],
            [b, 2],
        ]);
        const rows = liNodes();
        expect(rows[0]).toBe(first);
        expect(rows[2]).toBe(second);
        expect(rows.map(row => row.textContent)).toEqual(['A2', 'C', 'B']);
    });

    it('3. remove middle item', () => {
        const items = signal([
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' },
            { id: 'c', name: 'C' },
        ]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, () => item().name)
                )
            )
        );
        const [a0, , c0] = liNodes();
        items.set([
            { id: 'a', name: 'A' },
            { id: 'c', name: 'C' },
        ]);
        flushEffects();
        const [a1, c1] = liNodes();
        expect(a1).toBe(a0);
        expect(c1).toBe(c0);
        expect(liNodes().map(n => n.textContent)).toEqual(['A', 'C']);
    });

    it('4. reorder (swap) — DOM nodes are moved, not recreated', () => {
        const a = { id: 'a', name: 'A' };
        const b = { id: 'b', name: 'B' };
        const c = { id: 'c', name: 'C' };
        const items = signal([a, b, c]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, () => item().name)
                )
            )
        );
        const [na0, nb0, nc0] = liNodes();
        items.set([a, c, b]);
        flushEffects();
        const [na1, nc1, nb1] = liNodes();
        expect(na1).toBe(na0);
        expect(nb1).toBe(nb0);
        expect(nc1).toBe(nc0);
        expect(liNodes().map(n => n.textContent)).toEqual(['A', 'C', 'B']);
    });

    it('moves only the displaced nodes for a distant swap and a right rotation', () => {
        const items = signal([0, 1, 2, 3, 4, 5, 6]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    items,
                    id => id,
                    item => createElement('li', null, item)
                )
            )
        );
        const nodes = liNodes();
        const insert = vi.spyOn(document.querySelector('ul'), 'insertBefore');
        const checkOrder = order => {
            items.set(order);
            const rows = liNodes();
            expect(rows).toHaveLength(order.length);
            for (const [i, id] of order.entries()) expect(rows[i]).toBe(nodes[id]);
        };
        try {
            checkOrder([0, 5, 2, 3, 4, 1, 6]);
            expect(insert).toHaveBeenCalledTimes(2);
            insert.mockClear();
            checkOrder([6, 0, 5, 2, 3, 4, 1]);
            expect(insert).toHaveBeenCalledTimes(1);
        } finally {
            insert.mockRestore();
        }
    });

    it('abandons a rotation if building a new row moves the list to another parent', () => {
        const items = signal(['a', 'b', 'c']);
        const container = document.createElement('ul');
        const other = document.createDocumentFragment();
        const removed = [];
        const dispose = render(
            () =>
                forEach(
                    items,
                    id => id,
                    item => {
                        if (item() === 'd') other.append(...container.childNodes);
                        return createElement('li', { ref: recordRemoval(removed, item) }, item());
                    }
                ),
            container
        );
        mounted.push(dispose);
        items.set(['c', 'a', 'b', 'd']);
        expect(other.textContent).toBe('abc');
        expect(removed.sort()).toEqual(['a', 'b', 'c', 'd']);
    });

    it('restores a rotated row that removes itself on reconnection', () => {
        const items = signal(['a', 'b', 'c']);
        const tag = uniqueTag('x-rotated-row');
        let detach = false;
        customElements.define(
            tag,
            class extends HTMLElement {
                connectedCallback() {
                    if (detach) {
                        detach = false;
                        this.remove();
                    }
                }
            }
        );
        mount(() =>
            forEach(
                items,
                id => id,
                item => createElement(item() === 'c' ? tag : 'li', null, item())
            )
        );
        const row = document.querySelector(tag);
        detach = true;
        items.set(['c', 'a', 'b']);
        expect(document.body.firstElementChild).toBe(row);
        expect(liNodes().map(node => node.textContent)).toEqual(['a', 'b']);
    });

    it('disposes rows when a connecting row moves itself and its predecessor out of the list', () => {
        const items = signal(['c', 'a']);
        const other = document.createDocumentFragment();
        const tag = uniqueTag('x-move-pair');
        const tick = signal(0);
        const read = vi.fn(() => tick());
        const removed = [];
        customElements.define(
            tag,
            class extends HTMLElement {
                connectedCallback() {
                    other.append(this.previousSibling, this);
                }
            }
        );
        mount(() =>
            forEach(
                items,
                id => id,
                item =>
                    createElement(item() === 'b' ? tag : 'li', { ref: recordRemoval(removed, item) }, () => {
                        read();
                        return item();
                    })
            )
        );
        items.set(['a', 'b', 'c']);
        expect(other.textContent).toBe('ab');
        expect(removed.sort()).toEqual(['a', 'b', 'c']);
        read.mockClear();
        tick.set(1);
        expect(read).not.toHaveBeenCalled();
    });

    it('disposes removed rows in their most recent order and creates fresh rows for returning keys', () => {
        const items = signal(['a', 'b', 'c', 'd']);
        const removed = [];
        mount(() =>
            forEach(
                items,
                id => id,
                (item, index) => createElement('li', { ref: recordRemoval(removed, item) }, () => `${item()}:${index()}`)
            )
        );
        const [a, b, c, d] = liNodes();
        items.set(['d', 'c', 'b', 'a']);
        items.set(['a', 'e', 'c', 'f']);
        expect(removed).toEqual(['d', 'b']);
        expect(liNodes()[0]).toBe(a);
        expect(liNodes()[2]).toBe(c);

        items.set(['d', 'b', 'a']);
        const rows = liNodes();
        expect(removed).toEqual(['d', 'b', 'e', 'c', 'f']);
        expect(rows[0]).not.toBe(d);
        expect(rows[1]).not.toBe(b);
        expect(rows[2]).toBe(a);
        expect(rows.map(row => row.textContent)).toEqual(['d:0', 'b:1', 'a:2']);
    });

    it('restores moved indices and cleans up new rows after a key lookup fails', () => {
        const items = signal(['a', 'b']);
        const error = new Error('invalid key');
        const removed = [];
        mount(() =>
            forEach(
                items,
                id => {
                    if (id === 'invalid') throw error;
                    return id;
                },
                (item, index) => createElement('li', { ref: recordRemoval(removed, item) }, () => `${item()}:${index()}`)
            )
        );
        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            items.set(['b', 'c', 'invalid']);
            expect(report).toHaveBeenCalledWith(error);
        } finally {
            report.mockRestore();
        }
        items.set(['a', 'b']);
        expect(removed).toEqual(['c']);
        expect(liNodes().map(row => row.textContent)).toEqual(['a:0', 'b:1']);
    });

    it('disposes a partially built row immediately when its body throws on a deferred update', async () => {
        const items = signal(['a']);
        const count = signal(0);
        const error = new Error('row failed');
        const failed = [];
        const removed = [];
        const click = vi.fn();
        const deferred = vi.fn();
        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        setScheduler(queueMicrotask);
        try {
            const dispose = mount(() =>
                forEach(
                    items,
                    id => id,
                    item => {
                        if (item() === 'b' && failed.length < 2) {
                            effect(deferred);
                            failed.push(createElement('button', { 'on:click': click, ref: recordRemoval(removed, item) }, count));
                            throw error;
                        }
                        return createElement('li', null, () => item() + count());
                    }
                )
            );
            const [first] = liNodes();
            for (let attempt = 1; attempt <= 2; ++attempt) {
                items.set(['a', 'b']);
                await Promise.resolve();
                expect(report).toHaveBeenNthCalledWith(attempt, error);
                expect(removed).toHaveLength(attempt);
            }

            items.set(['a', 'b']);
            await Promise.resolve();
            count.set(1);
            await Promise.resolve();
            expect(liNodes()[0]).toBe(first);
            expect(liNodes().map(node => node.textContent)).toEqual(['a1', 'b1']);
            for (const button of failed) {
                button.click();
                expect(button.textContent).toBe('0');
            }
            expect(click).not.toHaveBeenCalled();
            expect(deferred).not.toHaveBeenCalled();
            dispose();
            expect(removed).toEqual(['b', 'b']);
        } finally {
            report.mockRestore();
            setScheduler(fn => fn());
        }
    });

    it('5. value update (same key, new value) updates body bindings; node identity preserved', () => {
        const items = signal([{ id: 'a', name: 'A' }]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, () => item().name)
                )
            )
        );
        const liBefore = liNodes()[0];
        items.set([{ id: 'a', name: 'A-updated' }]);
        flushEffects();
        const liAfter = liNodes()[0];
        expect(liAfter).toBe(liBefore);
        expect(liAfter.textContent).toBe('A-updated');
    });

    it('6. index update on reorder is reflected via index() getter', () => {
        const a = { id: 'a' };
        const b = { id: 'b' };
        const c = { id: 'c' };
        const items = signal([a, b, c]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    (item, index) => createElement('li', null, () => `${item().id}:${index()}`)
                )
            )
        );
        expect(liNodes().map(n => n.textContent)).toEqual(['a:0', 'b:1', 'c:2']);
        items.set([c, a, b]);
        flushEffects();
        expect(liNodes().map(n => n.textContent)).toEqual(['c:0', 'a:1', 'b:2']);
    });

    it('7. per-item sub-scope tears down on removal', () => {
        const cleanups = { a: 0, b: 0 };
        const items = signal([{ id: 'a' }, { id: 'b' }]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item =>
                        createElement('li', {
                            'data-id': item().id,
                            ref: el => {
                                if (el === null) cleanups[item().id]++;
                            },
                        })
                )
            )
        );
        items.set([{ id: 'a' }]);
        flushEffects();
        expect(cleanups.b).toBe(1);
        expect(cleanups.a).toBe(0);
    });

    it('8. per-item on:click is detached on removal', () => {
        const onClick = vi.fn();
        const items = signal([{ id: 'a' }, { id: 'b' }]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', { 'on:click': onClick, 'data-id': item().id }, item().id)
                )
            )
        );
        const removed = document.querySelector('[data-id="b"]');
        items.set([{ id: 'a' }]);
        flushEffects();
        // Dispatch on detached node — listener should not fire.
        removed.dispatchEvent(new Event('click'));
        expect(onClick).not.toHaveBeenCalled();
        // Still works on surviving node.
        document.querySelector('[data-id="a"]').dispatchEvent(new Event('click'));
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('9. full unmount via render dispose tears down everything', () => {
        const cleanups = [];
        const items = signal([{ id: 'a' }, { id: 'b' }]);
        const dispose = mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item =>
                        createElement('li', {
                            ref: el => {
                                if (el === null) cleanups.push(item().id);
                            },
                        })
                )
            )
        );
        expect(document.querySelectorAll('li').length).toBe(2);
        dispose();
        // Remove from `mounted` so afterEach doesn't double-dispose.
        mounted = mounted.filter(d => d !== dispose);
        expect(cleanups.sort()).toEqual(['a', 'b']);
        // After dispose the outer scope is dead: further signal writes must NOT
        // resurrect reactivity (no errors, no node churn).
        items.set([{ id: 'c' }]);
        flushEffects();
        expect(cleanups.sort()).toEqual(['a', 'b']);
    });

    it('10. empty array initial render', () => {
        const items = signal([]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, item.id)
                )
            )
        );
        expect(document.querySelectorAll('li').length).toBe(0);
        expect(document.querySelector('ul')).not.toBeNull();
    });

    it('11. empty → some → empty cycle', () => {
        const items = signal([]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, () => item().id)
                )
            )
        );
        expect(document.querySelectorAll('li').length).toBe(0);
        items.set([{ id: 'a' }, { id: 'b' }]);
        flushEffects();
        expect(liNodes().map(n => n.textContent)).toEqual(['a', 'b']);
        items.set([]);
        flushEffects();
        expect(document.querySelectorAll('li').length).toBe(0);
    });

    it('12. all items replaced (none share keys)', () => {
        const items = signal([{ id: 'a' }, { id: 'b' }]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, () => item().id)
                )
            )
        );
        const oldNodes = liNodes();
        items.set([{ id: 'x' }, { id: 'y' }, { id: 'z' }]);
        flushEffects();
        const newNodes = liNodes();
        expect(newNodes.map(n => n.textContent)).toEqual(['x', 'y', 'z']);
        for (const n of newNodes) expect(oldNodes).not.toContain(n);
    });

    it('13. body returning a non-Node is reported (effect error path)', () => {
        // @slimlib/jsx uses EAGER effects internally: forEach's reconciler
        // effect runs synchronously during render, so a non-Node returned by
        // body propagates up to the caller (preserving the stack trace)
        // instead of being swallowed by the deferred flush's console.error.
        expect(() =>
            mount(() =>
                createElement(
                    'ul',
                    null,
                    forEach(
                        () => [{ id: 'a' }],
                        item => item.id,
                        () => 'not a node'
                    )
                )
            )
        ).toThrow(/single Node/);
    });

    it('14. render dispose tears down per-item reactive children (no orphan scopes)', () => {
        // Regression test: per-item scopes used to be created during reconciler
        // effect re-runs, when activeScope is undefined — making them orphans
        // unreachable from the render scope. render() dispose then failed to
        // tear down per-item reactive children (function-child inner effects),
        // and they kept firing on shared-signal changes.
        //
        // The bug only manifests with the async default scheduler: with the
        // sync scheduler the reconciler effect runs synchronously while the
        // surrounding scope is still active. Use a manual flush queue here.
        const queue = [];
        setScheduler(fn => queue.push(fn));
        const flush = () => {
            while (queue.length) queue.shift()();
            flushEffects();
        };
        try {
            const shared = signal(0);
            const items = signal([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
            let itemFires = 0;
            const dispose = render(
                () =>
                    createElement(
                        'ul',
                        null,
                        forEach(
                            () => items(),
                            item => item.id,
                            item =>
                                createElement('li', null, () => {
                                    shared();
                                    item();
                                    itemFires++;
                                    return String(item().id);
                                })
                        )
                    ),
                document.body
            );
            flush();
            expect(itemFires).toBe(3);
            shared.set(1);
            flush();
            expect(itemFires).toBe(6);

            dispose();
            const before = itemFires;
            shared.set(2);
            flush();
            // Without the fix: orphan per-item scopes survive dispose and the
            // shared-signal write re-fires every item's inner effect.
            expect(itemFires).toBe(before);
        } finally {
            setScheduler(fn => fn());
            document.body.innerHTML = '';
        }
    });

    it('15. stale anchors dispose row scopes instead of reconciling detached DOM', () => {
        const items = signal([{ id: 'a' }, { id: 'b' }]);
        const shared = signal(0);
        let itemFires = 0;
        const dispose = render(
            () =>
                createElement(
                    'ul',
                    null,
                    forEach(
                        () => items(),
                        item => item.id,
                        item =>
                            createElement('li', null, () => {
                                shared();
                                itemFires++;
                                return item().id;
                            })
                    )
                ),
            document.body
        );
        mounted.push(dispose);
        expect(liNodes().map(n => n.textContent)).toEqual(['a', 'b']);
        expect(itemFires).toBe(2);

        document.querySelector('ul').replaceChildren();

        expect(() => {
            items.set([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
            flushEffects();
        }).not.toThrow();
        expect(liNodes()).toEqual([]);

        const before = itemFires;
        shared.set(1);
        flushEffects();
        expect(itemFires).toBe(before);
    });

    it('16. child disconnect can clear list anchors during removal', () => {
        const items = signal([{ id: 'clear' }, { id: 'kept' }]);
        const tag = uniqueTag('x-for-each-clear-on-disconnect');

        customElements.define(
            tag,
            class extends HTMLElement {
                _parent = null;

                connectedCallback() {
                    this._parent = this.parentNode;
                }

                disconnectedCallback() {
                    this._parent?.replaceChildren();
                }
            }
        );

        const dispose = render(
            () =>
                createElement(
                    'ul',
                    null,
                    forEach(
                        () => items(),
                        item => item.id,
                        item => (item().id === 'clear' ? createElement(tag, null) : createElement('li', null, item().id))
                    )
                ),
            document.body
        );
        mounted.push(dispose);
        expect(document.querySelector(tag)).not.toBeNull();
        expect(liNodes().map(n => n.textContent)).toEqual(['kept']);

        expect(() => {
            items.set([{ id: 'kept' }]);
            flushEffects();
        }).not.toThrow();
        expect(document.querySelector('ul').textContent).toBe('');
    });

    it('17. removal tolerates an entry node that is already detached', () => {
        const items = signal([{ id: 'a' }, { id: 'b' }]);
        const dispose = render(
            () =>
                createElement(
                    'ul',
                    null,
                    forEach(
                        () => items(),
                        item => item.id,
                        item => createElement('li', null, item().id)
                    )
                ),
            document.body
        );
        mounted.push(dispose);
        const [first] = liNodes();
        first.remove();

        expect(() => {
            items.set([{ id: 'b' }]);
            flushEffects();
        }).not.toThrow();
        expect(liNodes().map(n => n.textContent)).toEqual(['b']);
    });

    it('18. child connect can clear list anchors during insertion', () => {
        const items = signal([]);
        const tag = uniqueTag('x-for-each-clear-on-connect');

        customElements.define(
            tag,
            class extends HTMLElement {
                connectedCallback() {
                    this.parentNode?.replaceChildren();
                }
            }
        );

        const dispose = render(
            () =>
                createElement(
                    'ul',
                    null,
                    forEach(
                        () => items(),
                        item => item.id,
                        () => createElement(tag, null)
                    )
                ),
            document.body
        );
        mounted.push(dispose);

        expect(() => {
            items.set([{ id: 'a' }, { id: 'b' }]);
            flushEffects();
        }).not.toThrow();
        expect(document.querySelector('ul').textContent).toBe('');
    });

    it('19. final child connect can clear list anchors after insertion', () => {
        const items = signal([]);
        const tag = uniqueTag('x-for-each-clear-after-final-insert');

        customElements.define(
            tag,
            class extends HTMLElement {
                connectedCallback() {
                    this.parentNode?.replaceChildren();
                }
            }
        );

        const dispose = render(
            () =>
                createElement(
                    'ul',
                    null,
                    forEach(
                        () => items(),
                        item => item.id,
                        () => createElement(tag, null)
                    )
                ),
            document.body
        );
        mounted.push(dispose);

        expect(() => {
            items.set([{ id: 'a' }]);
            flushEffects();
        }).not.toThrow();
        expect(document.querySelector('ul').textContent).toBe('');
    });

    it('20. prepend exercises tail-trim retreat (unchanged tail stays in place)', () => {
        // Reconciler tail trim: with [b, c] → [a, b, c], head trim cannot
        // advance (newEntries[0] is the freshly-created `a`) but the tail trim
        // retreats past `c` then `b` because both are already in their final
        // DOM slots. Only `a` is left to insert.
        const items = signal([{ id: 'b' }, { id: 'c' }]);
        mount(() =>
            createElement(
                'ul',
                null,
                forEach(
                    () => items(),
                    item => item.id,
                    item => createElement('li', null, () => item().id)
                )
            )
        );
        expect(liNodes().map(n => n.textContent)).toEqual(['b', 'c']);
        const [bNode, cNode] = liNodes();

        items.set([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
        flushEffects();

        const after = liNodes();
        expect(after.map(n => n.textContent)).toEqual(['a', 'b', 'c']);
        // Tail-trim invariant: existing nodes are not moved, only `a` is
        // inserted before them.
        expect(after[1]).toBe(bNode);
        expect(after[2]).toBe(cNode);
    });
});
