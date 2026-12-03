// Tests for common/polyfills.js, run in a VM context whose window lacks Intl.Segmenter.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'common/polyfills.js'), 'utf8');

function loadWindow(win) {
    const context = vm.createContext({});
    context.window = Object.assign({ navigator: { language: 'fi-FI' } }, win);
    vm.runInContext(SOURCE, context);
    return context.window;
}

function segmenter(...args) {
    const window = loadWindow({ Intl: {} });
    return new window.Intl.Segmenter(...args);
}

// Plain arrays, so assert.deepEqual does not compare prototypes from the VM realm.
const segments = (s, input) => Array.from(s.segment(input), x => Object.assign({}, x));

test('Intl.Segmenter is added when missing and keeps a real one', () => {
    const window = loadWindow({ Intl: {} });
    assert.equal(typeof window.Intl.Segmenter, 'function');
    assert.equal(Object.prototype.toString.call(new window.Intl.Segmenter()), '[object Intl.Segmenter]');
    const native = function Segmenter() {};
    assert.equal(loadWindow({ Intl: { Segmenter: native } }).Intl.Segmenter, native);
    assert.equal(loadWindow({}).Intl, undefined);
});

test('grapheme segments keep combining marks with their base', () => {
    assert.deepEqual(segments(segmenter(), 'aé'), [
        { segment: 'a', index: 0, input: 'aé' },
        { segment: 'é', index: 1, input: 'aé' },
    ]);
});

test('word segments mark words as word-like', () => {
    assert.deepEqual(segments(segmenter('en', { granularity: 'word' }), "Hi, it's 42").map(s => [s.segment, s.isWordLike]), [
        ['Hi', true], [',', false], [' ', false], ["it's", true], [' ', false], ['42', true],
    ]);
});

test('sentence segments end at . ! ?', () => {
    assert.deepEqual(segments(segmenter('en', { granularity: 'sentence' }), 'One. Two! Three').map(s => s.segment),
        ['One. ', 'Two! ', 'Three']);
});

test('containing() finds the segment at an index', () => {
    const s = segmenter('en', { granularity: 'word' }).segment('foo bar');
    assert.equal(s.containing(5).segment, 'bar');
    assert.equal(s.containing().segment, 'foo');
    assert.equal(s.containing(7), undefined);
});

test('options, locales and errors follow Intl.Segmenter', () => {
    assert.deepEqual(Object.assign({}, segmenter(['de', 'en'], { granularity: 'word' }).resolvedOptions()),
        { locale: 'de', granularity: 'word' });
    assert.equal(segmenter().resolvedOptions().locale, 'fi-FI');
    const window = loadWindow({ Intl: {} });
    assert.deepEqual(Array.from(window.Intl.Segmenter.supportedLocalesOf('en')), ['en']);
    assert.throws(() => window.Intl.Segmenter(), /requires 'new'/);
    assert.throws(() => new window.Intl.Segmenter('en', { granularity: 'line' }), /Invalid granularity: line/);
});
