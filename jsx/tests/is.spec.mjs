import { describe, expect, it } from 'vitest';

import { setScheduler } from '@slimlib/store';

import { createElement } from '../src/index.ts';

setScheduler(fn => fn());

let counter = 0;
const uniqueTag = base => `${base}-${++counter}`;

const supportsCustomizedBuiltIns = () => {
    const tag = uniqueTag('x-slim-jsx-probe');
    try {
        class ProbeButton extends HTMLButtonElement {}
        customElements.define(tag, ProbeButton, { extends: 'button' });
        return document.createElement('button', { is: tag }) instanceof ProbeButton;
    } catch {
        return false;
    }
};

const itIf = supportsCustomizedBuiltIns() ? it : it.skip;

describe('customized built-in elements (is="...")', () => {
    itIf('upgrades a customized built-in produced by the jsx runtime', () => {
        const tag = uniqueTag('x-slim-jsx-counter');
        class CounterButton extends HTMLButtonElement {}
        customElements.define(tag, CounterButton, { extends: 'button' });

        const element = createElement('button', { is: tag });

        expect(element).toBeInstanceOf(CounterButton);
        expect(element).toBeInstanceOf(HTMLButtonElement);
    });

    itIf('isolates setter decisions for native and customized inputs in either creation order', () => {
        const tag = uniqueTag('x-slim-jsx-input');
        class CustomInput extends HTMLInputElement {
            set list(value) {
                this.suggestions = value;
            }
            set labels(value) {
                this.captions = value;
            }
        }
        customElements.define(tag, CustomInput, { extends: 'input' });

        // Both properties are getter-only on native inputs. Prime one on each prototype.
        const first = createElement('input', { list: 'countries' });
        const custom = createElement('input', { is: tag, list: ['Italy'], labels: ['Country'] });
        const last = createElement('input', { labels: 'country-label' });

        expect(first.getAttribute('list')).toBe('countries');
        expect(custom.suggestions).toEqual(['Italy']);
        expect(custom.captions).toEqual(['Country']);
        expect(last.getAttribute('labels')).toBe('country-label');
    });
});
