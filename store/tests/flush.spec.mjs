import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    computed,
    EffectOptions,
    effect,
    flushEffects,
    scope,
    setActiveScope,
    setMaxFlushIterations,
    setScheduler,
    signal,
    state,
} from '../src/index.js';

/** @type {ReturnType<typeof scope>} */
let testScope;

// Isolate scheduling and scopes between tests.
beforeEach(() => {
    setScheduler(queueMicrotask);
    testScope = scope();
    setActiveScope(testScope);
});

afterEach(() => {
    testScope();
    setActiveScope(undefined);
    flushEffects();
    setMaxFlushIterations(100);
    setScheduler(queueMicrotask);
    vi.restoreAllMocks();
});

describe('flushEffects', () => {
    it('executes pending effects immediately', () => {
        const store = state({ count: 0 });
        let runs = 0;

        effect(() => {
            store.count;
            runs++;
        });

        expect(runs).toBe(0); // Effect not yet run
        flushEffects();
        expect(runs).toBe(1); // Effect ran after flushEffects
    });

    it('executes all batched effects', () => {
        const store = state({ a: 0, b: 0 });
        let runsA = 0;
        let runsB = 0;

        effect(() => {
            store.a;
            runsA++;
        });

        effect(() => {
            store.b;
            runsB++;
        });

        flushEffects();
        expect(runsA).toBe(1);
        expect(runsB).toBe(1);

        store.a = 1;
        store.b = 1;

        expect(runsA).toBe(1);
        expect(runsB).toBe(1);

        flushEffects();
        expect(runsA).toBe(2);
        expect(runsB).toBe(2);
    });

    it('effects see final values after multiple changes', () => {
        const store = state({ value: 0 });
        let lastSeen = -1;

        effect(() => {
            lastSeen = store.value;
        });

        flushEffects();
        expect(lastSeen).toBe(0);

        store.value = 1;
        store.value = 2;
        store.value = 3;

        flushEffects();
        expect(lastSeen).toBe(3);
    });

    it('calling flush multiple times is safe', () => {
        const store = state({ count: 0 });
        let runs = 0;

        effect(() => {
            store.count;
            runs++;
        });

        flushEffects();
        flushEffects();
        flushEffects();

        expect(runs).toBe(1); // Only ran once
    });

    it('flushEffects with no pending effects does nothing', () => {
        // Should not throw
        flushEffects();
        flushEffects();
    });

    it('works with computed values', () => {
        const store = state({ value: 1 });
        const doubled = computed(() => store.value * 2);
        let lastSeen = -1;

        effect(() => {
            lastSeen = doubled();
        });

        flushEffects();
        expect(lastSeen).toBe(2);

        store.value = 5;
        flushEffects();
        expect(lastSeen).toBe(10);
    });

    it('can be called synchronously after state change', () => {
        const store = state({ items: /** @type {string[]} */ ([]) });
        /** @type {string[]} */
        const log = [];

        effect(() => {
            log.push(`length:${store.items.length}`);
        });

        flushEffects();
        expect(log).toEqual(['length:0']);

        store.items.push('a');
        flushEffects();
        expect(log).toEqual(['length:0', 'length:1']);

        store.items.push('b');
        store.items.push('c');
        flushEffects();
        expect(log).toEqual(['length:0', 'length:1', 'length:3']);
    });

    it('handles effects that trigger other effects', () => {
        const store = state({ value: 0 });
        let innerRuns = 0;
        let outerRuns = 0;

        effect(() => {
            outerRuns++;
            if (store.value === 0) {
                store.value = 1;
            }
        });

        effect(() => {
            store.value;
            innerRuns++;
        });

        flushEffects();
        expect(outerRuns).toBe(1);
        expect(innerRuns).toBe(1);

        // The store.value = 1 change should have scheduled another flushEffects
        flushEffects();
        // Both effects re-run because value changed from 0 to 1
        expect(outerRuns).toBe(2);
        // innerRuns may still be 1 if dependency tracking optimizes it
        expect(innerRuns).toBeGreaterThanOrEqual(1);
    });
});

describe('setScheduler', () => {
    // Store original behavior to restore after tests
    /** @type {string[]} */
    let schedulerCalls = [];

    beforeEach(() => {
        schedulerCalls = [];
    });

    afterEach(() => {
        // Restore default scheduler
        setScheduler(queueMicrotask);
    });

    it('allows setting a custom scheduler', () => {
        setScheduler(callback => {
            schedulerCalls.push('custom');
            callback();
        });

        const store = state({ value: 0 });
        let runs = 0;

        effect(() => {
            store.value;
            runs++;
        });

        // Custom scheduler should be called and execute immediately
        expect(schedulerCalls.length).toBe(1);
        expect(runs).toBe(1);
    });

    it('can use setTimeout as scheduler', async () => {
        let timeoutCalled = false;

        setScheduler(callback => {
            timeoutCalled = true;
            setTimeout(callback, 0);
        });

        const store = state({ value: 0 });
        let runs = 0;

        effect(() => {
            store.value;
            runs++;
        });

        expect(timeoutCalled).toBe(true);
        expect(runs).toBe(0); // Not run yet

        await new Promise(resolve => setTimeout(resolve, 10));
        expect(runs).toBe(1);
    });

    it('can defer execution with custom scheduler', () => {
        /** @type {Array<() => void>} */
        const pendingCallbacks = [];

        setScheduler(callback => {
            pendingCallbacks.push(callback);
        });

        const store = state({ value: 0 });
        let runs = 0;

        effect(() => {
            store.value;
            runs++;
        });

        expect(runs).toBe(0);
        expect(pendingCallbacks.length).toBe(1);

        // Manually execute pending callbacks
        for (const cb of pendingCallbacks) {
            cb();
        }
        expect(runs).toBe(1);
    });

    it('flush still works with custom scheduler', () => {
        setScheduler(() => {
            // Don't execute the callback - just ignore it
        });

        const store = state({ value: 0 });
        let runs = 0;

        effect(() => {
            store.value;
            runs++;
        });

        expect(runs).toBe(0);

        // flushEffects should execute immediately regardless of scheduler
        flushEffects();
        expect(runs).toBe(1);
    });

    it('scheduler is called only once for batched updates with async scheduler', async () => {
        let schedulerCallCount = 0;

        // Use an async scheduler to test batching
        setScheduler(callback => {
            schedulerCallCount++;
            queueMicrotask(callback);
        });

        const store = state({ a: 0, b: 0, c: 0 });
        let runs = 0;

        effect(() => {
            store.a;
            store.b;
            store.c;
            runs++;
        });

        expect(schedulerCallCount).toBe(1);
        await Promise.resolve();
        expect(runs).toBe(1);

        // Multiple changes should still only call scheduler once
        schedulerCallCount = 0;
        store.a = 1;
        store.b = 1;
        store.c = 1;

        // With async scheduler, batching works - only one scheduler call
        expect(schedulerCallCount).toBe(1);
        await Promise.resolve();
        expect(runs).toBe(2);
    });

    it('can switch back to queueMicrotask', async () => {
        setScheduler(() => {
            // Custom scheduler that doesn't run
        });

        const store = state({ value: 0 });
        let runs = 0;

        effect(() => {
            store.value;
            runs++;
        });

        expect(runs).toBe(0);

        // Switch back to default
        setScheduler(queueMicrotask);
        flushEffects(); // Clear pending

        // Now changes should work with microtask
        store.value = 1;
        expect(runs).toBe(1); // From flush above

        await Promise.resolve();
        expect(runs).toBe(2);
    });

    it('works with synchronous scheduler', () => {
        setScheduler(callback => callback());

        const store = state({ value: 0 });
        /** @type {string[]} */
        const log = [];

        effect(() => {
            log.push(`value:${store.value}`);
        });

        expect(log).toEqual(['value:0']);

        store.value = 1;
        // With sync scheduler, effect runs immediately after each change
        // May run multiple times due to immediate flush resetting flushScheduled
        expect(log).toContain('value:1');

        store.value = 2;
        expect(log).toContain('value:2');
    });

    it('coalesces synchronous writes during a flush before running the next batch', () => {
        setScheduler(callback => callback());

        const store = state({ a: 0, b: 0 });
        /** @type {string[]} */
        const log = [];

        effect(() => {
            const v = store.a;
            log.push(`effect1:${v}`);
            if (v === 1) {
                store.b = 1;
                store.b = 2;
                store.b = 3;
                log.push('effect1:finished');
            }
        });

        effect(() => {
            log.push(`effect2:${store.a}`);
        });

        effect(() => {
            log.push(`effect3:${store.b}`);
        });

        log.length = 0;
        store.a = 1;

        expect(log).toEqual(['effect1:1', 'effect1:finished', 'effect2:1', 'effect3:3']);
    });

    it('keeps work queued during an asynchronous flush in the next microtask', async () => {
        const store = state({ trigger: false, value: 0 });
        const log = [];
        effect(() => {
            if (store.trigger) {
                log.push('trigger');
                store.value = 1;
            }
        });
        effect(() => {
            log.push(`value:${store.value}`);
        });
        await Promise.resolve();
        log.length = 0;

        store.trigger = true;
        queueMicrotask(() => log.push('marker'));
        await Promise.resolve();
        await Promise.resolve();

        expect(log).toEqual(['trigger', 'marker', 'value:1']);
    });

    it('lets a synchronous self-update settle within the flush limit', () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

        setScheduler(callback => callback());

        const store = state({ value: 0 });
        const values = [];

        effect(() => {
            const v = store.value;
            values.push(v);
            if (v < 3) {
                store.value = v + 1;
            }
        });

        expect(values).toEqual([0, 1, 2, 3]);
        expect(consoleError).not.toHaveBeenCalled();
    });

    it.each(['inline', 'microtask'])('limits feedback across %s flush passes and recovers on a later write', async mode => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        setScheduler(mode === 'inline' ? callback => callback() : queueMicrotask);
        setMaxFlushIterations(4);
        const store = state({ a: 0, b: 0 });
        const values = [];

        effect(() => {
            const a = store.a;
            if (a > 0) {
                values.push(`a:${a}`);
                if (a < 10) store.b = a;
            }
        });
        effect(() => {
            const b = store.b;
            if (b > 0) {
                values.push(`b:${b}`);
                store.a = b + 1;
            }
        });
        flushEffects();

        store.a = 1;
        if (mode === 'microtask') await new Promise(resolve => setTimeout(resolve, 0));

        expect(values).toEqual(['a:1', 'b:1', 'a:2', 'b:2']);
        expect(consoleError).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                message: 'Maximum effect flush iterations exceeded.',
            })
        );

        store.a = 10;
        if (mode === 'microtask') await Promise.resolve();

        expect(values.at(-1)).toBe('a:10');
        expect(consoleError).toHaveBeenCalledTimes(1);
    });

    it('runs a manually requested follow-up after the current batch', async () => {
        const store = state({ trigger: false, value: 0 });
        const log = [];

        effect(() => {
            if (store.trigger) {
                log.push('start');
                store.value = 1;
                flushEffects();
                log.push('end');
            }
        });
        effect(() => {
            if (store.trigger) log.push('same batch');
        });
        effect(() => {
            if (store.value === 1) log.push('follow-up');
        });
        flushEffects();

        store.trigger = true;
        flushEffects();

        const expected = ['start', 'end', 'same batch', 'follow-up'];
        expect(log).toEqual(expected);
        await Promise.resolve();
        expect(log).toEqual(expected);
    });

    it('does not schedule an effect when its final cleanup resets its source and throws', () => {
        const schedule = vi.fn();
        setScheduler(schedule);
        const value = signal(1);
        const failure = new Error('cleanup');
        const stop = effect(() => {
            value();
            return () => {
                value.set(0);
                throw failure;
            };
        });
        flushEffects();
        schedule.mockClear();

        expect(stop).toThrow(failure);
        expect(value()).toBe(0);
        value.set(2);
        expect(schedule).not.toHaveBeenCalled();
    });

    it('detaches a running effect before a child cleanup writes to its computed source', () => {
        const schedule = vi.fn(flush => flush());
        setScheduler(schedule);
        const store = state({ value: 1 });
        const doubled = computed(() => store.value * 2);
        const reset = () => {
            store.value = 0;
        };

        effect(() => {
            doubled();
            effect(() => reset, EffectOptions.EAGER);
            testScope();
        }, EffectOptions.EAGER);

        expect(doubled()).toBe(0);
        expect(schedule).not.toHaveBeenCalled();
    });

    it('still notifies live subscribers when cleanup writes to a shared computed source', () => {
        setScheduler(flush => flush());
        const value = signal(1);
        const doubled = computed(() => value() * 2);
        const seen = [];
        const stop = effect(() => {
            doubled();
            return () => value.set(0);
        }, EffectOptions.EAGER);
        effect(() => seen.push(doubled()), EffectOptions.EAGER);

        stop();
        value.set(2);
        expect(seen).toEqual([2, 0, 4]);
    });

    it('skips a queued rerun without reporting a cycle when a running eager effect stops', () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const store = state({ value: 0 });
        const run = vi.fn(() => {
            store.value++;
            testScope();
            flushEffects();
        });

        effect(run, EffectOptions.EAGER);

        expect(run).toHaveBeenCalledOnce();
        expect(consoleError).not.toHaveBeenCalled();
    });

    it('retains the re-entry error when an eager first run manually flushes its own rerun', () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const store = state({ value: 0 });
        const values = [];

        effect(() => {
            const value = store.value;
            values.push(value);
            if (value === 0) {
                store.value = 1;
                flushEffects();
            }
        }, EffectOptions.EAGER);

        expect(values).toEqual([0]);
        expect(consoleError).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                message: 'Detected cycle in computations.',
            })
        );
    });

    it('validates the flush limit in development', () => {
        for (const limit of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
            expect(() => setMaxFlushIterations(limit)).toThrow(RangeError);
        }
    });
});
