//@ts-nocheck

// @angular/core
import {
    computed as angularComputed,
    effect as angularEffect,
    signal as angularSignal,
    Injector,
    untracked,
    ɵChangeDetectionScheduler,
    ɵEffectScheduler,
} from '@angular/core';
// @vue/reactivity
import { shallowRef, computed as vueComputed, effect as vueEffect, effectScope as vueEffectScope } from '@vue/reactivity';
// svelte/internal/client
import * as svelteInternal from 'svelte/internal/client';

// @preact/signals-core
import { batch as preactBatch, computed as preactComputed, effect as preactEffect, signal as preactSignal } from '@preact/signals-core';

let preactCleanups = [];
const preactFramework = {
    name: '@preact/signals-core',
    signal: initial => {
        const s = preactSignal(initial);
        return {
            read: () => s.value,
            write: v => {
                s.value = v;
            },
        };
    },
    computed: fn => {
        const c = preactComputed(fn);
        return { read: () => c.value };
    },
    effect: fn => preactCleanups.push(preactEffect(fn)),
    withBatch: fn => preactBatch(fn),
    withBuild: fn => fn(),
    cleanup: () => {
        preactCleanups.forEach(c => {
            c();
        });
        preactCleanups = [];
    },
};

// alien-signals
import {
    computed as alienComputed,
    effect as alienEffect,
    effectScope as alienEffectScope,
    signal as alienSignal,
    endBatch,
    startBatch,
} from 'alien-signals';

let alienScope = null;
const alienFramework = {
    name: 'alien-signals',
    signal: initial => {
        const s = alienSignal(initial);
        return { read: () => s(), write: v => s(v) };
    },
    computed: fn => {
        const c = alienComputed(fn);
        return { read: () => c() };
    },
    effect: fn =>
        alienEffect(() => {
            fn();
        }),
    withBatch: fn => {
        startBatch();
        fn();
        endBatch();
    },
    withBuild: fn => {
        let out;
        alienScope = alienEffectScope(() => {
            out = fn();
        });
        return out;
    },
    cleanup: () => {
        if (alienScope) {
            alienScope();
            alienScope = null;
        }
    },
};

// @reactively/core
import { Reactive, stabilize } from '@reactively/core';

const reactivelyFramework = {
    name: '@reactively/core',
    signal: initial => {
        const r = new Reactive(initial);
        return { read: () => r.get(), write: v => r.set(v) };
    },
    computed: fn => {
        const r = new Reactive(fn);
        return { read: () => r.get() };
    },
    effect: fn => new Reactive(fn, true),
    withBatch: fn => {
        fn();
        stabilize();
    },
    withBuild: fn => fn(),
    cleanup: () => {},
};

// solid-js
import { createEffect, createMemo, createRoot, createSignal, batch as solidBatch } from 'solid-js/dist/solid.cjs';

let solidDispose = null;
const solidFramework = {
    name: 'solid-js',
    signal: initial => {
        const [get, set] = createSignal(initial);
        return { read: () => get(), write: v => set(v) };
    },
    computed: fn => {
        const memo = createMemo(fn);
        return { read: () => memo() };
    },
    effect: fn => createEffect(fn),
    withBatch: fn => solidBatch(fn),
    withBuild: fn =>
        createRoot(dispose => {
            solidDispose = dispose;
            return fn();
        }),
    cleanup: () => {
        if (solidDispose) {
            solidDispose();
            solidDispose = null;
        }
    },
};

// Vue reactivity
const vueScheduled = [];
let vueScope = null;
const vueFramework = {
    name: '@vue/reactivity',
    signal: initial => {
        const data = shallowRef(initial);
        return {
            read: () => data.value,
            write: v => {
                data.value = v;
            },
        };
    },
    computed: fn => {
        const c = vueComputed(fn);
        return { read: () => c.value };
    },
    effect: fn => {
        const t = vueEffect(fn, {
            scheduler: () => {
                vueScheduled.push(t.effect);
            },
        });
    },
    withBatch: fn => {
        fn();
        while (vueScheduled.length) {
            vueScheduled.pop().run();
        }
    },
    withBuild: fn => {
        vueScope = vueEffectScope();
        return vueScope.run(fn);
    },
    cleanup: () => {
        if (vueScope) {
            vueScope.stop();
            vueScope = null;
        }
    },
};

// Angular Signals
class ArrayEffectScheduler {
    queue = new Set();

    schedule(handle) {
        this.queue.add(handle);
    }

    add(e) {
        this.queue.add(e);
    }

    remove(handle) {
        if (!this.queue.has(handle)) {
            return;
        }
        this.queue.delete(handle);
    }

    flush() {
        for (const handle of this.queue) {
            handle.run();
        }
        this.queue.clear();
    }
}

const angularScheduler = new ArrayEffectScheduler();

const createAngularInjector = () => ({
    injector: Injector.create({
        providers: [
            { provide: ɵChangeDetectionScheduler, useValue: { notify() {} } },
            { provide: ɵEffectScheduler, useValue: angularScheduler },
        ],
    }),
});

let angularInjectorObj = createAngularInjector();

const angularFramework = {
    name: '@angular/core',
    signal: initial => {
        const s = angularSignal(initial);
        return {
            read: () => s(),
            write: v => s.set(v),
        };
    },
    computed: fn => {
        const c = angularComputed(fn);
        return { read: () => c() };
    },
    effect: fn => {
        angularEffect(fn, angularInjectorObj);
    },
    withBatch: fn => {
        fn();
        angularScheduler.flush();
    },
    withBuild: fn => {
        let res;
        angularEffect(() => {
            res = untracked(fn);
        }, angularInjectorObj);
        angularScheduler.flush();
        return res;
    },
    cleanup: () => {
        angularInjectorObj.injector.destroy();
        angularInjectorObj = createAngularInjector();
    },
};

// Svelte v5
// NOTE: Uses private, internal APIs from svelte/internal/client
let svelteCleanup = () => {};
const svelteFramework = {
    name: 'svelte v5',
    signal: initial => {
        const s = svelteInternal.state(initial);
        return {
            read: () => svelteInternal.get(s),
            write: v => svelteInternal.set(s, v),
        };
    },
    computed: fn => {
        const c = svelteInternal.derived(fn);
        return { read: () => svelteInternal.get(c) };
    },
    effect: fn => {
        svelteInternal.render_effect(fn);
    },
    withBatch: fn => svelteInternal.flush(fn),
    withBuild: fn => {
        let res;
        svelteCleanup = svelteInternal.effect_root(() => {
            res = fn();
        });
        return res;
    },
    cleanup: () => {
        svelteCleanup();
        svelteCleanup = () => {};
    },
};

export const comparisonFrameworks = [
    preactFramework,
    alienFramework,
    reactivelyFramework,
    solidFramework,
    vueFramework,
    angularFramework,
    svelteFramework,
];
