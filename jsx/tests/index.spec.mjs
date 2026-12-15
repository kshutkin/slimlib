import { afterEach, describe, expect, it } from 'vitest';

import { flushEffects, setScheduler, signal } from '@slimlib/store';

import { createContext, createElement, Fragment, inject, Provider, render } from '../src/index.ts';
import { jsx, jsxDEV, jsxs, Fragment as RuntimeFragment } from '../src/jsx-runtime.ts';

// JSX itself does not schedule — it relies entirely on @slimlib/store's scheduler.
// Install a synchronous scheduler so effects run on creation/write inline; this
// is what makes the existing assertion patterns work without explicit flushes.
setScheduler(fn => fn());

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

describe('@slimlib/jsx public surface', () => {
    it('exports the public API', () => {
        expect(createElement).toBeTypeOf('function');
        expect(render).toBeTypeOf('function');
        expect(Fragment).toBeTypeOf('function');
        expect(createContext).toBeTypeOf('function');
        expect(Provider).toBeTypeOf('function');
        expect(inject).toBeTypeOf('function');
    });

    it('exposes the jsx-runtime', () => {
        expect(jsx).toBeTypeOf('function');
        expect(jsxs).toBeTypeOf('function');
        expect(jsxDEV).toBeTypeOf('function');
        expect(RuntimeFragment).toBe(Fragment);
    });
});

describe('render lifecycle', () => {
    it('dispose removes only the DOM inserted by that render', () => {
        const root = document.createElement('div');
        root.append('before');

        const dispose = render(() => createElement('span', null, 'app'), root);
        root.append('after');

        expect(root.innerHTML).toBe('before<span>app</span>after');
        dispose();
        expect(root.innerHTML).toBe('beforeafter');
    });

    it('dispose removes fragment and top-level dynamic output', () => {
        const root = document.createElement('div');
        const value = signal('a');
        const dispose = render(() => createElement(Fragment, null, createElement('span', null, 'static'), () => value()), root);

        expect(root.textContent).toBe('statica');
        value.set('b');
        flushEffects();
        expect(root.textContent).toBe('staticb');

        dispose();
        expect(root.innerHTML).toBe('');
    });

    it('dispose leaves unrelated DOM when the inserted range was externally changed', () => {
        const root = document.createElement('div');
        const dispose = render(
            () => createElement(Fragment, null, createElement('span', null, 'app'), createElement('b', null, 'end')),
            root
        );

        root.querySelector('b').remove();
        root.append('after');

        dispose();
        expect(root.innerHTML).toBe('<span>app</span>after');
    });

    it('dispose handles an empty render root', () => {
        const root = document.createElement('div');
        root.append('before');

        const dispose = render(() => null, root);
        root.append('after');

        expect(root.innerHTML).toBe('beforeafter');
        expect(() => dispose()).not.toThrow();
        expect(root.innerHTML).toBe('beforeafter');
    });
});

describe('createElement — static rendering', () => {
    it('creates an HTML element when props are omitted', () => {
        expect(createElement('div')).toBeInstanceOf(HTMLDivElement);
    });

    it('accepts undefined props with or without children', () => {
        expect(createElement('div', undefined)).toBeInstanceOf(HTMLDivElement);
        expect(createElement('div', undefined, 'hello').textContent).toBe('hello');
    });

    it('creates an element with text child', () => {
        mount(() => createElement('div', null, 'hello'));
        expect(document.body.innerHTML).toBe('<div>hello</div>');
    });

    it('renders nested elements', () => {
        mount(() => createElement('div', null, createElement('span', null, 'a'), createElement('b', null, 'b')));
        expect(document.body.innerHTML).toBe('<div><span>a</span><b>b</b></div>');
    });

    it('flattens arrays of children', () => {
        mount(() => createElement('ul', null, [createElement('li', null, '1'), createElement('li', null, '2')]));
        expect(document.body.innerHTML).toBe('<ul><li>1</li><li>2</li></ul>');
    });

    it('skips null/undefined/boolean children', () => {
        mount(() => createElement('div', null, 'a', null, undefined, true, false, 'b'));
        expect(document.body.innerHTML).toBe('<div>ab</div>');
    });

    it('coerces number/bigint to text', () => {
        mount(() => createElement('div', null, 42, ' ', 7n));
        expect(document.body.innerHTML).toBe('<div>42 7</div>');
    });
});

describe('Fragment', () => {
    it('renders its children directly (no wrapper)', () => {
        mount(() => createElement(Fragment, null, createElement('a', null, '1'), createElement('b', null, '2')));
        expect(document.body.innerHTML).toBe('<a>1</a><b>2</b>');
    });

    it('is just a function returning children', () => {
        expect(Fragment({ children: 'x' })).toBe('x');
    });
});

describe('Function components', () => {
    it('calls components with props + children', () => {
        const Greet = props => createElement('p', null, 'hi ', props.name, ' ', props.children);
        mount(() => createElement(Greet, { name: 'world' }, '!'));
        expect(document.body.innerHTML).toBe('<p>hi world !</p>');
    });
});

describe('Prop / attribute / property handling', () => {
    it('uses property setter when one exists on the prototype', () => {
        mount(() => createElement('input', { value: 'abc' }));
        const input = document.querySelector('input');
        expect(input.value).toBe('abc');
    });

    it('falls back to setAttribute when no setter exists', () => {
        mount(() => createElement('div', { 'data-foo': 'bar' }));
        expect(document.querySelector('div').getAttribute('data-foo')).toBe('bar');
    });

    it('ignores setters inherited from Object.prototype for plain props', () => {
        const div = createElement('div', { ['__proto__']: 'plain' });
        expect(div.getAttribute('__proto__')).toBe('plain');
        expect(Object.getPrototypeOf(div)).toBe(HTMLDivElement.prototype);
    });

    it('handles boolean attributes via IDL setter (disabled)', () => {
        mount(() => createElement('button', { disabled: true }, 'x'));
        const btn = document.querySelector('button');
        expect(btn.disabled).toBe(true);
        expect(btn.hasAttribute('disabled')).toBe(true);
    });

    it('removes boolean attribute when set to false', () => {
        mount(() => createElement('button', { disabled: false }, 'x'));
        const btn = document.querySelector('button');
        expect(btn.disabled).toBe(false);
    });

    it('prop:foo forces property assignment', () => {
        mount(() => createElement('div', { 'prop:customThing': 123 }));
        const div = document.querySelector('div');
        expect(div.customThing).toBe(123);
        expect(div.hasAttribute('customThing')).toBe(false);
    });

    it('attr:foo forces setAttribute', () => {
        mount(() => createElement('input', { 'attr:value': 'default' }));
        const input = document.querySelector('input');
        expect(input.getAttribute('value')).toBe('default');
    });

    it('on:event registers an event listener', () => {
        let clicks = 0;
        mount(() => createElement('button', { 'on:click': () => clicks++ }, 'x'));
        const btn = document.querySelector('button');
        btn.click();
        btn.click();
        expect(clicks).toBe(2);
    });

    it('ref callback receives the element', () => {
        let captured = null;
        mount(() => createElement('span', { ref: el => (captured = el) }, 'x'));
        expect(captured).toBe(document.querySelector('span'));
    });

    it('ref callback receives null on dispose', () => {
        let captured;
        const dispose = mount(() => createElement('span', { ref: el => (captured = el) }, 'x'));
        expect(captured).not.toBe(null);
        dispose();
        expect(captured).toBe(null);
    });
});

describe('Reactive props', () => {
    it('function prop value subscribes and updates', () => {
        const cls = signal('a');
        mount(() => createElement('div', { className: () => cls() }));
        const div = document.querySelector('div');
        expect(div.className).toBe('a');
        cls.set('b');
        flushEffects();
        expect(div.className).toBe('b');
    });

    it('disposes prop effect on unmount', () => {
        const cls = signal('a');
        const dispose = mount(() => createElement('div', { className: () => cls() }));
        const div = document.querySelector('div');
        expect(div.className).toBe('a');
        dispose();
        cls.set('b');
        flushEffects();
        expect(div.className).toBe('a');
    });

    it('falls back to an attribute when an upgrade shadows an inherited setter', () => {
        const tag = 'x-readonly-title';
        const title = signal('initial');
        mount(() => createElement(tag, { title }));
        const el = document.querySelector(tag);
        title.set('before');
        expect(el.title).toBe('before');

        customElements.define(
            tag,
            class extends HTMLElement {
                get title() {
                    return 'readonly';
                }
            }
        );
        title.set('after');
        expect(el.title).toBe('readonly');
        expect(el.getAttribute('title')).toBe('after');
    });

    it('discovers a setter added by a custom element upgrade', () => {
        const tag = 'my-upgrade-el';
        const foo = signal('initial');
        mount(() => createElement(tag, { foo }));
        const el = document.querySelector(tag);
        // Pre-upgrade: no IDL setter on HTMLElement.prototype, so falls back to setAttribute.
        expect(el.getAttribute('foo')).toBe('initial');

        class MyUpgradeEl extends HTMLElement {
            set foo(v) {
                this._foo = v;
            }
            get foo() {
                return this._foo;
            }
        }
        customElements.define(tag, MyUpgradeEl);
        // happy-dom may not auto-upgrade existing nodes; ensure the prototype is swapped so
        // the IDL setter is reachable on the existing element.
        if (!(el instanceof MyUpgradeEl)) Object.setPrototypeOf(el, MyUpgradeEl.prototype);

        foo.set('after-upgrade');
        flushEffects();
        // The fix: post-upgrade, the reactive update must hit the IDL setter, not the stale null cache.
        expect(el._foo).toBe('after-upgrade');
    });
});

describe('Reactive children', () => {
    it('function child renders and reacts to signal updates', () => {
        const count = signal(0);
        mount(() => createElement('div', null, 'count=', () => count()));
        const div = document.querySelector('div');
        expect(div.textContent).toBe('count=0');
        count.set(1);
        flushEffects();
        expect(div.textContent).toBe('count=1');
        count.set(42);
        flushEffects();
        expect(div.textContent).toBe('count=42');
    });

    it('function child swaps between element types', () => {
        const showA = signal(true);
        mount(() => createElement('div', null, () => (showA() ? createElement('a', null, 'A') : createElement('b', null, 'B'))));
        const div = document.querySelector('div');
        expect(div.innerHTML).toBe('<!----><a>A</a><!---->');
        showA.set(false);
        flushEffects();
        expect(div.innerHTML).toBe('<!----><b>B</b><!---->');
    });

    it('disposes child effect on unmount', () => {
        const count = signal(0);
        const dispose = mount(() => createElement('div', null, () => count()));
        const div = document.querySelector('div');
        expect(div.textContent).toBe('0');
        dispose();
        count.set(99);
        flushEffects();
        expect(div.textContent).toBe('0');
    });

    it('bare signal works as a child and as a prop value (no wrapper closure)', () => {
        // Signals are callable, so they're accepted directly anywhere the
        // renderer accepts a reactive function — no `() => sig()` wrapper.
        const cls = signal('a');
        const text = signal('hello');
        mount(() => createElement('div', { className: cls }, text));
        const div = document.querySelector('div');
        expect(div.className).toBe('a');
        expect(div.textContent).toBe('hello');
        cls.set('b');
        text.set('world');
        flushEffects();
        expect(div.className).toBe('b');
        expect(div.textContent).toBe('world');
    });

    it('reactive function at render root updates after initial paint (regression: stale DocumentFragment parent)', () => {
        // A render factory that returns a function (reactive child) rather than a Node
        // went through a throwaway DocumentFragment. Subsequent reactive updates must
        // operate on the real container (document.body), not the now-empty fragment.
        const visible = signal(true);
        mount(() => () => (visible() ? 'shown' : 'hidden'));
        expect(document.body.textContent).toBe('shown');
        visible.set(false);
        flushEffects();
        expect(document.body.textContent).toBe('hidden');
        visible.set(true);
        flushEffects();
        expect(document.body.textContent).toBe('shown');
    });

    it('function component returning reactive child updates correctly at render root', () => {
        const count = signal(0);
        const Comp = () => () => count();
        mount(() => createElement(Comp, null));
        expect(document.body.textContent).toBe('0');
        count.set(1);
        flushEffects();
        expect(document.body.textContent).toBe('1');
        count.set(42);
        flushEffects();
        expect(document.body.textContent).toBe('42');
    });

    it('Fragment with single reactive child updates correctly at render root', () => {
        const visible = signal(true);
        mount(() => createElement(Fragment, null, () => (visible() ? 'yes' : 'no')));
        expect(document.body.textContent).toBe('yes');
        visible.set(false);
        flushEffects();
        expect(document.body.textContent).toBe('no');
    });
});

describe('jsx-runtime', () => {
    it('jsx() works like createElement', () => {
        const dispose = render(() => jsx('div', { id: 'x', children: 'hi' }), document.body);
        mounted.push(dispose);
        expect(document.body.innerHTML).toBe('<div id="x">hi</div>');
    });

    it('jsxs() handles array children', () => {
        const dispose = render(() => jsxs('ul', { children: [jsx('li', { children: '1' }), jsx('li', { children: '2' })] }), document.body);
        mounted.push(dispose);
        expect(document.body.innerHTML).toBe('<ul><li>1</li><li>2</li></ul>');
    });

    it('jsx() supports Fragment', () => {
        const dispose = render(
            () => jsx(Fragment, { children: [jsx('a', { children: '1' }), jsx('b', { children: '2' })] }),
            document.body
        );
        mounted.push(dispose);
        expect(document.body.innerHTML).toBe('<a>1</a><b>2</b>');
    });
});
