import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    activeScope,
    computed,
    disposeScopeChildren,
    EffectOptions,
    effect,
    flushEffects,
    getParentScope,
    scope,
    setScheduler,
    signal,
    state,
} from '../src/index.js';

const { EAGER, DEFERRED } = EffectOptions;

describe('disposed owners', () => {
    afterEach(() => {
        setScheduler(queueMicrotask);
        vi.restoreAllMocks();
    });

    it.each([DEFERRED, EAGER])('leaves no scheduled work or subscriptions in mode %i', mode => {
        const owner = scope();
        const value = signal(0);
        const schedule = vi.fn();
        setScheduler(schedule);
        const cleanup = vi.fn();
        const run = vi.fn(() => {
            value();
            return cleanup;
        });
        let stop;
        owner(() => {
            owner();
            stop = effect(run, mode);
            expect(activeScope).toBe(owner);
        });
        expect(run).not.toHaveBeenCalled();
        expect(cleanup).not.toHaveBeenCalled();
        owner();
        value.set(1);
        expect(schedule).not.toHaveBeenCalled();
        flushEffects();
        stop();
        stop();
        expect(run).not.toHaveBeenCalled();
        expect(cleanup).not.toHaveBeenCalled();
    });

    it('closes implicit and explicit child scopes but honors an explicit live parent', () => {
        const owner = scope();
        const live = scope();
        const ignored = vi.fn();
        const cleanup = vi.fn();
        owner(() => {
            owner();
            const child = scope(ignored);
            expect(getParentScope(child)).toBe(owner);
            expect(child(ignored)).toBe(child);
            child();
            scope(onDispose => onDispose(cleanup), live);
        });
        scope(ignored, owner)(ignored);
        expect(ignored).not.toHaveBeenCalled();
        expect(cleanup).not.toHaveBeenCalled();
        live();
        expect(cleanup).toHaveBeenCalledOnce();
    });

    it.each([DEFERRED, EAGER])('handles an effect that disposes its own owner in mode %i', mode => {
        const owner = scope();
        const value = signal(0);
        const nested = vi.fn(() => value());
        const deferred = vi.fn();
        owner(() => {
            effect(() => {
                owner();
                effect(nested, EAGER);
                effect(deferred);
            }, mode);
        });
        flushEffects();
        value.set(1);
        flushEffects();
        expect(nested).not.toHaveBeenCalled();
        expect(deferred).not.toHaveBeenCalled();
    });

    it.each([DEFERRED, EAGER])('stops tracking immediately when the running effect loses its owner in mode %i', mode => {
        const owner = scope();
        const before = signal(0);
        const after = signal(0);
        const schedule = vi.fn();
        setScheduler(schedule);
        owner(() => {
            effect(() => {
                before();
                owner();
                after();
                after.set(1);
            }, mode);
        });
        expect(schedule).toHaveBeenCalledTimes(mode === DEFERRED ? 1 : 0);
        schedule.mockClear();
        flushEffects();
        before.set(1);
        after.set(2);
        flushEffects();
        expect(schedule).not.toHaveBeenCalled();
    });

    it.each([DEFERRED, EAGER])('runs cleanup returned after disposal immediately and only once in mode %i', mode => {
        const owner = scope();
        const events = [];
        let stop;
        owner(() => {
            stop = effect(() => {
                effect(() => () => events.push('child'), EAGER);
                owner();
                events.push('continued');
                return () => events.push('cleanup');
            }, mode);
        });
        flushEffects();
        expect(events).toEqual(['child', 'continued', 'cleanup']);
        stop();
        owner();
        expect(events).toHaveLength(3);
    });

    it('does not resume tracking a stopped effect when a nested computed returns', () => {
        const owner = scope();
        const source = state({ value: 0 });
        const other = signal(0);
        const derived = computed(() => other());
        const close = computed(() => owner());
        const schedule = vi.fn();
        setScheduler(schedule);
        owner(() => {
            effect(() => {
                close();
                derived();
                return () => source.value;
            }, EAGER);
        });
        other.set(1);
        source.value++;
        flushEffects();
        expect(schedule).not.toHaveBeenCalled();
    });

    it('reports a throwing cleanup once when an effect stops itself on rerun', () => {
        const tick = signal(0);
        const firstCleanup = vi.fn();
        const failure = new Error('late cleanup');
        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        const stop = effect(() => {
            if (tick() === 0) return firstCleanup;
            stop();
            return () => {
                throw failure;
            };
        }, EAGER);
        tick.set(1);
        flushEffects();
        stop();
        expect(firstCleanup).toHaveBeenCalledOnce();
        expect(report).toHaveBeenCalledExactlyOnceWith(failure);
        expect(activeScope).toBeUndefined();
    });

    it('keeps new effects when only the current children of a live owner are disposed', () => {
        const owner = scope();
        const value = signal(0);
        const run = vi.fn(() => value());
        owner(onDispose => {
            onDispose(() => effect(run, EAGER));
            disposeScopeChildren(owner);
        });
        value.set(1);
        flushEffects();
        owner();
        value.set(2);
        flushEffects();
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('preserves teardown order and isolates errors while the closed scope is active', () => {
        const owner = scope();
        const events = [];
        const error = new Error('cleanup');
        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        const late = label => {
            events.push(label);
            effect(() => {
                events.push('late');
                return () => events.push('cleanup');
            }, EAGER);
            effect(() => events.push('deferred'));
        };
        owner(onDispose => {
            onDispose(() => late('scope'));
            effect(() => () => late('effect'), EAGER);
            scope(onChildDispose =>
                onChildDispose(() => {
                    late('child');
                    throw error;
                })
            );
            owner();
        });
        flushEffects();
        expect(events).toEqual(['child', 'effect', 'scope']);
        expect(report).toHaveBeenCalledExactlyOnceWith(error);
    });
});
