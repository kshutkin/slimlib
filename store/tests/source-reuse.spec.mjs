import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { currentComputing } from '../src/core.js';
import {
    computed,
    EffectOptions,
    effect,
    flushEffects,
    scope,
    setActiveScope,
    signal,
    state,
    untracked,
    unwrapValue,
} from '../src/index.js';

function sourceLinks(node) {
    const links = [];
    for (let link = node.$_sources; link !== undefined; link = link.$_nextDep) {
        links.push(link);
    }
    return links;
}

describe('source read tracking', () => {
    let testScope;

    beforeEach(() => {
        testScope = scope();
        setActiveScope(testScope);
    });

    afterEach(() => {
        testScope();
        setActiveScope(undefined);
        flushEffects();
    });

    for (const kind of ['signal', 'state', 'computed']) {
        it(`tracks consecutive ${kind} reads`, () => {
            const source = kind === 'state' ? state({ value: 1 }) : signal(1);
            const read = kind === 'computed' ? computed(source) : kind === 'signal' ? source : () => source.value;
            let node;
            const sum = computed(() => {
                node = currentComputing;
                let value = 0;
                for (let i = 0; i < 1000; i++) value += read();
                return value;
            });
            expect(sum()).toBe(1000);
            expect(sourceLinks(node)).toHaveLength(1);
            if (kind !== 'state') source.set(2);
            else source.value = 2;
            expect(sum()).toBe(2000);
            expect(sourceLinks(node)).toHaveLength(1);
        });
    }

    for (const kind of ['signal', 'state', 'computed']) {
        it(`detaches a replaced source before a repeated ${kind} read returns`, () => {
            const toggle = signal(false);
            const source = kind === 'state' ? state({ value: 1 }) : signal(1);
            const read = kind === 'computed' ? computed(source) : kind === 'signal' ? source : () => source.value;
            const obsolete = signal(1);
            let runs = 0;
            effect(() => {
                ++runs;
                const switched = toggle();
                read();
                if (switched) {
                    read();
                    // This source belonged to the old branch and must already be detached.
                    obsolete.set(2);
                } else {
                    obsolete();
                }
            }, 1);
            expect(runs).toBe(1);

            toggle.set(true);
            flushEffects();
            // Expose any spurious rerun queued by the obsolete source's write.
            flushEffects();

            expect(obsolete()).toBe(2);
            expect(runs).toBe(2);
        });
    }

    it.each([
        ['computed', false],
        ['computed', true],
        ['signal', false],
        ['state', false],
        ['branch switch', false],
    ])('preserves a later computed’s invalidation after %s reads (nested: %s)', (kind, nested) => {
        const phase = signal(0);
        const source = signal(0);
        const payload = signal(0);
        const repeatedSource = kind === 'state' ? state({ value: 0 }) : signal(0);
        const repeated = kind === 'computed' ? computed(repeatedSource) : kind === 'state' ? () => repeatedSource.value : repeatedSource;
        const replacement = signal(0);
        const later = computed(() => source() + untracked(payload));
        let updated = false;
        const values = [];

        effect(() => {
            const step = phase();
            repeated();
            if (kind === 'branch switch' && step !== 0) {
                replacement();
            } else {
                repeated();
            }
            if (step === 1 && !updated) {
                updated = true;
                if (nested) {
                    // A nested subscriber can attach and detach before this run reads later again.
                    effect(() => {
                        later();
                    }, EffectOptions.EAGER)();
                }
                payload.set(1);
                source.set(1);
                source.set(0);
            }
            if (step < 2) values.push(later());
        }, EffectOptions.EAGER);
        expect(values).toEqual([0]);

        phase.set(1);
        flushEffects();
        flushEffects();
        expect(values.at(-1)).toBe(1);

        // Once the effect drops the computed, polling can skip reverted writes again.
        phase.set(2);
        flushEffects();
        payload.set(2);
        source.set(1);
        source.set(0);
        expect(later()).toBe(1);
    });

    it('keeps separate observations when a signal is written between reads', () => {
        const source = signal(1);
        let node;
        const value = computed(() => {
            node = currentComputing;
            const before = source();
            source.set(2);
            return before + source();
        });
        expect(value()).toBe(3);
        expect(sourceLinks(node)).toHaveLength(2);
        expect(sourceLinks(node).map(entry => entry.$_storedValue)).toEqual([1, 2]);
    });

    it('keeps computed observations separate when a source changes between reads', () => {
        const source = signal(1);
        const unrelated = signal(0);
        effect(() => {
            unrelated();
        }, EffectOptions.EAGER);
        const derived = computed(() => source() * 2);
        let node;
        const result = computed(() => {
            node = currentComputing;
            const before = derived();
            source.set(2);
            return before + derived();
        });
        expect(result()).toBe(6);
        expect(sourceLinks(node).map(link => link.$_version)).toEqual([1, 2]);

        unrelated.set(1);
        expect(result()).toBe(8);
        expect(sourceLinks(node).map(link => link.$_version)).toEqual([2]);
    });

    it('records a single direct read before an indirect refresh changes its version', () => {
        const source = signal(1);
        const unrelated = signal(0);
        effect(() => {
            unrelated();
        }, EffectOptions.EAGER);
        const derived = computed(source);
        const indirect = computed(derived);
        let node;
        const result = computed(() => {
            node = currentComputing;
            const before = derived();
            source.set(2);
            indirect();
            return before;
        });
        expect(result()).toBe(1);
        const [direct] = sourceLinks(node);
        expect(direct.$_version).toBe(1);
        expect(direct.$_source.$_version).toBe(2);
        unrelated.set(1);
        expect(result()).toBe(2);
    });

    it('leaves the sources cleared when refreshing a repeated computed disposes its consumer', () => {
        const source = signal(1);
        const trigger = signal(false);
        const derived = computed(() => {
            const value = source();
            if (value === 2) stop();
            return value;
        });
        let node;
        const stop = effect(() => {
            node = currentComputing;
            const update = trigger();
            derived();
            if (update) {
                source.set(2);
                expect(derived()).toBe(2);
            }
        }, EffectOptions.EAGER);
        trigger.set(true);
        flushEffects();
        expect(sourceLinks(node)).toHaveLength(0);
    });

    it('keeps separate observations when raw state changes without notification', () => {
        const source = state({ value: 1 });
        let node;
        const value = computed(() => {
            node = currentComputing;
            const before = source.value;
            unwrapValue(source).value = 2;
            return before + source.value;
        });
        expect(value()).toBe(3);
        expect(sourceLinks(node).map(entry => entry.$_storedValue)).toEqual([1, 2]);
    });

    for (const live of [false, true]) {
        it(`handles dependency insertion (live: ${live})`, () => {
            const toggle = signal(false);
            const sources = Array.from({ length: 32 }, () => signal(1));
            const extra = signal(10);
            const sum = computed(() => {
                const includeExtra = toggle();
                let value = 0;
                for (let i = 0; i < 16; i++) value += sources[i]();
                if (includeExtra) value += extra();
                for (let i = 16; i < 32; i++) value += sources[i]();
                return value;
            });
            if (live)
                effect(() => {
                    sum();
                }, 1);
            expect(sum()).toBe(32);
            toggle.set(true);
            flushEffects();
            expect(sum()).toBe(42);
            toggle.set(false);
            flushEffects();
            expect(sum()).toBe(32);
            extra.set(100);
            flushEffects();
            expect(sum()).toBe(32);
            sources[31].set(2);
            flushEffects();
            expect(sum()).toBe(33);
        });
    }

    it('retains a non-consecutive repeated source when a branch is removed', () => {
        const toggle = signal(false);
        const a = signal(1);
        const b = signal(2);
        const c = signal(3);
        const values = [];
        effect(() => {
            const switched = toggle();
            const first = a();
            values.push(switched ? first + c() : first + b() + a());
        }, 1);
        toggle.set(true);
        flushEffects();
        b.set(10);
        flushEffects();
        a.set(2);
        flushEffects();
        expect(values).toEqual([4, 4, 5]);
    });

    it('shares each observation with its live source and retains it during polling', () => {
        const a = signal(1);
        const b = signal(2);
        let node;
        const sum = computed(() => {
            node = currentComputing;
            return a() + b();
        });

        expect(sum()).toBe(3);
        const [first, second] = sourceLinks(node);
        expect(first.$_source.$_first).toBeUndefined();
        expect(second.$_source.$_first).toBeUndefined();

        const stop = effect(() => {
            sum();
        }, 1);
        expect(first.$_source.$_first).toBe(first);
        expect(second.$_source.$_first).toBe(second);

        stop();
        expect(first.$_source.$_first).toBeUndefined();
        expect(second.$_source.$_first).toBeUndefined();
        expect(node.$_sources).toBe(first);
        expect(first.$_nextDep).toBe(second);
        a.set(6);
        expect(sum()).toBe(8);
    });

    it('reconciles sources when a getter rereads its consumer during live promotion', () => {
        const useNewTail = signal(false);
        // Keep enough sources to build the subscription index when the tail changes.
        const common = Array.from({ length: 8 }, () => signal(1));
        const oldTail = signal(10);
        const newTail = signal(20);
        const store = state({ value: 1 });
        const child = computed(() => store.value);
        const duringPromotion = [];
        let installGetter = true;
        const sum = computed(() => {
            const useNew = useNewTail();
            const childValue = child();
            const total = common.reduce((value, read) => value + read(), childValue) + (useNew ? newTail() : oldTail());
            if (installGetter) {
                // Invalidate the child after reading it, so it polls the getter during promotion.
                installGetter = false;
                let reread = true;
                Object.defineProperty(store, 'value', {
                    configurable: true,
                    get() {
                        if (reread) {
                            reread = false;
                            useNewTail.set(true);
                            duringPromotion.push(untracked(sum));
                        }
                        return 1;
                    },
                });
            }
            return total;
        });

        expect(sum()).toBe(19);
        const values = [];
        effect(() => {
            values.push(sum());
        }, EffectOptions.EAGER);
        flushEffects();
        expect(duringPromotion).toEqual([29]);
        expect(values.at(-1)).toBe(29);
        values.length = 0;

        oldTail.set(100);
        flushEffects();
        expect(values).toEqual([]);
        newTail.set(21);
        flushEffects();
        common[0].set(2);
        flushEffects();
        expect(values).toEqual([30, 31]);
    });

    it('stops promoting sources discarded by a getter', () => {
        const replaceSources = signal(false);
        const oldTail = signal(10);
        const store = state({ value: 1 });
        const child = computed(() => store.value);
        let runs = 0;
        const sum = computed(() => {
            ++runs;
            if (replaceSources()) return 20;
            const value = child() + oldTail();
            // Invalidate the child after reading it, so it polls the getter during promotion.
            Object.defineProperty(store, 'value', {
                configurable: true,
                get() {
                    if (!replaceSources()) {
                        replaceSources.set(true);
                        untracked(sum);
                    }
                    return 1;
                },
            });
            return value;
        });

        expect(sum()).toBe(11);
        const values = [];
        effect(() => {
            values.push(sum());
        }, EffectOptions.EAGER);
        flushEffects();
        expect(values.at(-1)).toBe(20);

        const runsBeforeWrite = runs;
        oldTail.set(100);
        flushEffects();
        expect(runs).toBe(runsBeforeWrite);
    });

    it('retains the live subscription for a repeated source in a wide computed', () => {
        const includeTail = signal(true);
        const sources = Array.from({ length: 9 }, () => signal(1));
        const tail = signal(40);
        let runs = 0;
        const sum = computed(() => {
            ++runs;
            const include = includeTail();
            const total = sources.reduce((value, read) => value + read(), 0);
            return include ? total + sources[0]() + tail() : total;
        });
        const values = [];
        const subscribe = () =>
            effect(() => {
                values.push(sum());
            }, 1);

        expect(sum()).toBe(50);
        const dispose = subscribe();
        includeTail.set(false);
        flushEffects();
        tail.set(5);
        flushEffects();
        sources[0].set(2);
        flushEffects();
        expect(values).toEqual([50, 9, 10]);

        dispose();
        const runsBeforeWrite = runs;
        sources[0].set(3);
        flushEffects();
        expect(runs).toBe(runsBeforeWrite);
        expect(sum()).toBe(11);

        subscribe();
        sources[0].set(4);
        flushEffects();
        expect(values).toEqual([50, 9, 10, 11, 12]);
    });

    it('preserves dependencies across nested computations and thrown errors', () => {
        const mode = signal(0);
        const oldSources = Array.from({ length: 12 }, () => signal(1));
        const newSources = Array.from({ length: 12 }, () => signal(2));
        const child = computed(() => newSources.reduce((sum, read) => sum + read(), 0));
        let node;
        const parent = computed(() => {
            node = currentComputing;
            const currentMode = mode();
            if (currentMode === 0) return oldSources.reduce((sum, read) => sum + read(), 0);
            const result = child();
            if (currentMode === 1) throw new Error('retry');
            return result + newSources.reduce((sum, read) => sum + read(), 0);
        });
        effect(() => {
            try {
                parent();
            } catch {}
        }, 1);
        expect(parent()).toBe(12);
        mode.set(1);
        expect(() => parent()).toThrow('retry');
        mode.set(2);
        expect(parent()).toBe(48);
        expect(sourceLinks(node)).toHaveLength(14);
        newSources[0].set(3);
        expect(parent()).toBe(50);
        oldSources[0].set(100);
        expect(parent()).toBe(50);
    });
});
