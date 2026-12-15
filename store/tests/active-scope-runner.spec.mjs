/**
 * Tests for the runner's activeScope save/restore behavior.
 *
 * The effect is the active owner while it runs. Its parent link connects
 * nested scopes and effects to the owner that was active at creation.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    activeScope,
    disposeScopeChildren,
    EffectOptions,
    effect,
    flushEffects,
    getParentScope,
    registerScopeCleanup,
    scope,
    setActiveScope,
    signal,
} from '../src/index.js';
import { trackSymbol } from '../src/symbols.js';

function flushPromises() {
    return new Promise(resolve => setTimeout(resolve));
}

async function flushAll() {
    await Promise.resolve();
    flushEffects();
    await flushPromises();
}

describe('runner sets activeScope to the executing effect', () => {
    afterEach(() => {
        setActiveScope(undefined);
    });

    it('uses its disposer as the active owner on the first deferred run', async () => {
        const outer = scope();
        setActiveScope(outer);

        let observed;
        const stop = effect(() => {
            observed = activeScope;
        });

        // After effect() returns, but before the flush, activeScope is still outer.
        expect(activeScope).toBe(outer);

        setActiveScope(undefined);
        await flushAll();

        expect(observed).toBe(stop);
        expect(getParentScope(observed)).toBe(outer);
        outer();
    });

    it('uses the same active owner on deferred reruns', async () => {
        const outer = scope();
        setActiveScope(outer);

        const s = signal(0);
        const seen = [];
        const stop = effect(() => {
            s();
            seen.push(activeScope);
        });

        setActiveScope(undefined);
        await flushAll();
        expect(activeScope).toBeUndefined();

        s.set(1);
        await flushAll();
        s.set(2);
        await flushAll();

        expect(seen).toEqual([stop, stop, stop]);
        outer();
    });

    it('uses the same active owner on the initial eager run and reruns', async () => {
        const outer = scope();
        setActiveScope(outer);

        const s = signal(0);
        const seen = [];
        const stop = effect(() => {
            s();
            seen.push(activeScope);
        }, EffectOptions.EAGER);

        // First run already happened synchronously.
        expect(seen).toEqual([stop]);

        setActiveScope(undefined);
        s.set(1);
        await flushAll();
        s.set(2);
        await flushAll();

        expect(seen).toEqual([stop, stop, stop]);
        outer();
    });

    it('runner restores the previous activeScope after the callback finishes', async () => {
        const outer = scope();
        setActiveScope(outer);

        effect(() => {});
        setActiveScope(undefined);

        await flushAll();

        // After the flush, activeScope must be what it was before the flush.
        expect(activeScope).toBeUndefined();
        outer();
    });

    it('runner correctly nests when an EAGER effect creates another EAGER effect', () => {
        const outer = scope();
        setActiveScope(outer);

        let outerSeen;
        let innerSeen;
        let innerStop;
        let afterInnerSeen;

        const outerStop = effect(() => {
            outerSeen = activeScope;
            innerStop = effect(() => {
                innerSeen = activeScope;
            }, EffectOptions.EAGER);
            // After the inner finishes, the outer's activeScope should be restored.
            afterInnerSeen = activeScope;
        }, EffectOptions.EAGER);

        expect(outerSeen).toBe(outerStop);
        expect(getParentScope(outerSeen)).toBe(outer);
        expect(innerSeen).toBe(innerStop);
        expect(getParentScope(innerSeen)).toBe(outerStop);
        expect(afterInnerSeen).toBe(outerStop);
        expect(activeScope).toBe(outer);
        outer();
    });
});

describe('effects own their nested effects and scopes', () => {
    afterEach(() => {
        setActiveScope(undefined);
    });

    it('manually stopping a deferred effect also stops its child effect', async () => {
        const outer = scope();
        setActiveScope(outer);

        let innerRuns = 0;
        const s = signal(0);

        const stop = effect(() => {
            effect(() => {
                s();
                innerRuns++;
            });
        });

        setActiveScope(undefined);
        await flushAll();
        expect(innerRuns).toBe(1);

        stop();

        s.set(1);
        await flushAll();
        expect(innerRuns).toBe(1);
        outer();
    });

    it('disposing a scope cascades through an eager effect to its child effect', async () => {
        const outer = scope();
        setActiveScope(outer);

        let innerRuns = 0;
        const s = signal(0);

        effect(() => {
            effect(() => {
                s();
                innerRuns++;
            });
        }, EffectOptions.EAGER);

        // Outer ran synchronously; inner is DEFERRED so it flushes next tick.
        setActiveScope(undefined);
        await flushAll();
        expect(innerRuns).toBe(1);

        outer();
        s.set(1);
        await flushAll();
        expect(innerRuns).toBe(1);
    });

    it('keeps mixed children across reruns and disposes them newest first', async () => {
        const outer = scope();
        setActiveScope(outer);

        const run = signal(0);
        const order = [];
        const stop = effect(() => {
            const id = run();
            effect(() => () => order.push(`effect ${id}`), EffectOptions.EAGER);
            const childScope = scope(onDispose => {
                onDispose(() => order.push(`scope ${id}`));
            });
            expect(getParentScope(childScope)).toBe(activeScope);
            expect(getParentScope(activeScope)).toBe(outer);
            return () => order.push(`outer ${id}`);
        }, EffectOptions.EAGER);

        setActiveScope(undefined);
        run.set(1);
        await flushAll();
        expect(order).toEqual(['outer 0']);

        stop();
        expect(order).toEqual(['outer 0', 'scope 1', 'effect 1', 'scope 0', 'effect 0', 'outer 1']);
        outer();
    });

    it('honors an explicit parent scope and restores the effect owner after nested scope setup', () => {
        const parent = scope();
        const explicitCleanup = vi.fn();
        const implicitCleanup = vi.fn();
        const stop = effect(() => {
            scope(onDispose => onDispose(explicitCleanup), parent);
            scope(onDispose => onDispose(implicitCleanup));
        }, EffectOptions.EAGER);

        stop();
        expect(implicitCleanup).toHaveBeenCalledOnce();
        expect(explicitCleanup).not.toHaveBeenCalled();
        parent();
        expect(explicitCleanup).toHaveBeenCalledOnce();
    });
});

describe('disposing the current children of a live binding', () => {
    it('ignores cleanup registration without an owner', () => {
        const cleanup = vi.fn();
        registerScopeCleanup(undefined, cleanup);
        expect(cleanup).not.toHaveBeenCalled();
    });

    it('looks up the parent registry once per new effect or scope', () => {
        const owner = scope();
        let reads = 0;
        const parent = new Proxy(owner, {
            get(target, key) {
                if (key === trackSymbol) reads++;
                return target[key];
            },
        });
        setActiveScope(parent);
        try {
            effect(() => {}, EffectOptions.EAGER);
            expect(reads).toBe(1);
            scope();
            expect(reads).toBe(2);
        } finally {
            setActiveScope(undefined);
            owner();
        }
    });

    it('stores one cleanup directly and promotes it to an ordered array on the second registration', () => {
        const owner = scope();
        const events = [];
        const first = () => events.push(1);
        const second = () => events.push(2);
        registerScopeCleanup(owner, first);
        expect(owner[trackSymbol].$_cleanups).toBe(first);
        registerScopeCleanup(owner, second);
        expect(owner[trackSymbol].$_cleanups).toEqual([first, second]);
        registerScopeCleanup(owner, () => events.push(3));
        disposeScopeChildren(owner);
        owner();
        expect(events).toEqual([1, 2, 3]);
    });

    it('detaches the cleanup array before callbacks register new work', () => {
        const owner = scope();
        const events = [];
        registerScopeCleanup(owner, () => {
            events.push(head.$_cleanups);
            registerScopeCleanup(owner, () => events.push('next'));
        });
        const head = owner[trackSymbol];
        registerScopeCleanup(owner, () => events.push('second'));

        disposeScopeChildren(owner);
        expect(events).toEqual([undefined, 'second']);
        owner();
        expect(events).toEqual([undefined, 'second', 'next']);
    });

    it('releases the drained list and leaves the owner ready for new cleanups', () => {
        const owner = scope();
        const cleanup = vi.fn();
        registerScopeCleanup(owner, cleanup);
        disposeScopeChildren(owner);
        expect(owner[trackSymbol]).toBeNull();
        disposeScopeChildren(owner);
        expect(cleanup).toHaveBeenCalledOnce();
        registerScopeCleanup(owner, cleanup);
        owner();
        expect(cleanup).toHaveBeenCalledTimes(2);
    });

    it('reports a throwing single cleanup once and preserves its new registration', () => {
        const owner = scope();
        const next = vi.fn();
        const error = new Error('cleanup failed');
        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            registerScopeCleanup(owner, () => {
                registerScopeCleanup(owner, next);
                throw error;
            });
            disposeScopeChildren(owner);
            expect(next).not.toHaveBeenCalled();
            owner();
            expect(next).toHaveBeenCalledOnce();
            expect(report).toHaveBeenCalledExactlyOnceWith(error);
        } finally {
            report.mockRestore();
        }
    });

    it('drains children before cleanups and accepts new registrations on the next run', () => {
        const tick = signal(0);
        const events = [];
        const stop = effect(() => {
            const id = tick();
            registerScopeCleanup(activeScope, () => events.push(`first ${id}`));
            scope(onDispose => onDispose(() => events.push(`child ${id}`)));
            registerScopeCleanup(activeScope, () => events.push(`second ${id}`));
            return () => disposeScopeChildren(stop);
        }, EffectOptions.EAGER);

        tick.set(1);
        flushEffects();
        expect(events).toEqual(['child 0', 'first 0', 'second 0']);
        stop();
        expect(events).toEqual(['child 0', 'first 0', 'second 0', 'child 1', 'first 1', 'second 1']);
    });

    it('keeps new children registered during teardown for the next disposal', () => {
        const cleanup = vi.fn();
        const owner = scope();
        disposeScopeChildren(undefined);
        disposeScopeChildren(owner);
        registerScopeCleanup(owner, () => scope(onDispose => onDispose(cleanup), owner));

        disposeScopeChildren(owner);
        expect(cleanup).not.toHaveBeenCalled();
        owner();
        expect(cleanup).toHaveBeenCalledOnce();
    });

    it('does not re-enter cleanup or rebuild a subtree if a child stops its owner', () => {
        const tick = signal(0);
        const cleanup = vi.fn(() => disposeScopeChildren(stop));
        const build = vi.fn(() => {
            tick();
            scope(onDispose => onDispose(() => stop()));
            return cleanup;
        });
        const stop = effect(build, EffectOptions.EAGER);

        tick.set(1);
        flushEffects();
        expect(build).toHaveBeenCalledOnce();
        expect(cleanup).toHaveBeenCalledOnce();
        registerScopeCleanup(stop, cleanup);
        disposeScopeChildren(stop);
        expect(cleanup).toHaveBeenCalledOnce();
    });
});

describe('activeScope is restored even when the callback throws', () => {
    afterEach(() => {
        setActiveScope(undefined);
    });

    it('DEFERRED throw caught by flush loop: activeScope restored to pre-runner value', async () => {
        const outer = scope();
        setActiveScope(outer);

        effect(() => {
            throw new Error('boom');
        });

        // Leave activeScope as undefined when the flush runs, so we can detect
        // whether the runner's restore was honored.
        setActiveScope(undefined);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        await Promise.resolve();
        flushEffects();
        await flushPromises();

        errSpy.mockRestore();

        // After the flush, restore the owner that was active before it started.
        expect(activeScope).toBeUndefined();

        outer();
    });

    it('REALISTIC: effect created after a throwing DEFERRED flush is NOT bound to the throwing scope', async () => {
        // Component A: creates an effect inside its scope that throws on flush.
        const scopeA = scope();
        setActiveScope(scopeA);
        effect(() => {
            throw new Error('A failed');
        });
        setActiveScope(undefined);

        // Microtask boundary: the flush fires. If the runner doesn't restore
        // activeScope on throw, the failed effect remains the active owner.
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        await Promise.resolve();
        flushEffects();
        await flushPromises();
        errSpy.mockRestore();

        // User code resumes, believes no scope is active, creates a free effect.
        let bCleanupCalls = 0;
        effect(() => {
            return () => {
                bCleanupCalls++;
            };
        });
        await flushAll();

        // Dispose scopeA (component A teardown). If the free effect leaked
        // into scopeA via a dangle, its cleanup would fire here.
        scopeA();

        // Correct behavior: the unrelated effect was NOT tracked by scopeA,
        // so its cleanup is not called. (Without the runner's restore on
        // throw, this would be 1 — proving the leak.)
        expect(bCleanupCalls).toBe(0);
    });
});
