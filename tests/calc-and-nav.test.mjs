import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const amount = require('../miniprogram/lib/amount.js');
const nav = require('../miniprogram/lib/nav.js');
const calcHost = require('../miniprogram/lib/calc-host.js');

test('unified calculator supports allowZero, clean formatting and full arithmetic', () => {
  assert.equal(amount.calculate('0', { allowZero: true }).error, '');
  assert.equal(amount.calculate('0', { allowZero: true }).clean, '0');
  assert.equal(amount.calculate('25000', { allowZero: true }).clean, '25000');
  assert.equal(amount.calculate('10.50', { allowZero: true }).clean, '10.5');
  assert.equal(amount.calculate('18.5×2+6.8').clean, '43.8');
  assert.equal(amount.calculate('100÷4−5').clean, '20');
  // Default (allowZero false) still enforces > 0
  assert.ok(amount.calculate('0').error);
});

test('calc-keypad popup component evaluates arithmetic and emits confirmed value', (t) => {
  let def;
  globalThis.Component = (d) => {
    def = d;
  };
  t.after(() => {
    delete globalThis.Component;
  });
  const path = require.resolve('../miniprogram/components/calc-keypad/index.js');
  delete require.cache[path];
  require(path);

  const emitted = [];
  const comp = {
    properties: { inline: false, visible: true, value: '100', label: '当前余额', unit: '¥', allowZero: true, disabled: false },
    data: structuredClone(def.data),
    setData(patch) {
      Object.assign(this.data, patch);
    },
    triggerEvent(name, detail) {
      emitted.push({ name, detail });
    },
    ...def.methods,
  };
  def.observers.visible.call(comp, true);
  assert.equal(comp.data.draft, '100');

  // Typing an operator keeps existing initial value (100+25×2 = 150)
  for (const k of ['+', '2', '5', '×', '2']) {
    comp.tapKey({ currentTarget: { dataset: { key: k } } });
  }
  assert.equal(comp.data.exprMode, true);
  assert.equal(comp.data.preview, '150');

  // First primary tap evaluates "="; second confirms and closes
  comp.tapPrimary();
  assert.equal(comp.data.draft, '150');
  assert.equal(comp.data.exprMode, false);
  assert.equal(emitted.length, 0);

  comp.tapPrimary();
  assert.equal(emitted[0].name, 'confirm');
  assert.equal(emitted[0].detail.value, '150');
  assert.equal(emitted[1].name, 'close');
});

test('calc-host opens nested field paths and routes confirmed values to the field handler', () => {
  const received = [];
  const host = {
    ...calcHost,
    data: { busy: false, disabled: false, calcOpen: false, form: { target: '50000' }, parts: [{ amount: '88' }] },
    setData(patch) {
      Object.assign(this.data, patch);
    },
    input(e) {
      received.push({ field: e.currentTarget.dataset.field, value: e.detail.value });
    },
  };
  host.openCalc({
    currentTarget: { dataset: { field: 'parts[0].amount', handler: 'input', label: '餐饮金额', unit: '¥' } },
  });
  assert.equal(host.data.calcOpen, true);
  assert.equal(host.data.calcValue, '88');
  host.confirmCalc({ detail: { value: '120' } });
  assert.equal(host.data.calcOpen, false);
  assert.deepEqual(received, [{ field: 'parts[0].amount', value: '120' }]);
});

test('nav.goOrBack pops back cleanly instead of duplicating pages already in the stack', (t) => {
  const actions = [];
  globalThis.wx = {
    navigateBack: (o) => actions.push({ type: 'back', delta: o?.delta || 1 }),
    navigateTo: (o) => actions.push({ type: 'to', url: o.url }),
  };
  globalThis.getCurrentPages = () => [
    { route: 'pages/home/index' },
    { route: 'pages/family/index' },
    { route: 'pages/overview/index' },
  ];
  t.after(() => {
    delete globalThis.wx;
    delete globalThis.getCurrentPages;
  });

  // Family is already 1 step back -> pop back with delta 1!
  nav.goOrBack('/pages/family/index?month=2027-01&from=jars');
  assert.deepEqual(actions[0], { type: 'back', delta: 1 });

  // Home is 2 steps back -> pop back with delta 2!
  nav.goOrBack('/pages/home/index');
  assert.deepEqual(actions[1], { type: 'back', delta: 2 });

  // Assets is not in stack -> navigateTo normally!
  nav.goOrBack('/statements/assets?month=2027-01');
  assert.deepEqual(actions[2], { type: 'to', url: '/statements/assets?month=2027-01' });
});

test('no native digit/number inputs remain in any WXML page', () => {
  const root = new URL('../miniprogram/', import.meta.url);
  const wxmls = readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.wxml'));
  for (const file of wxmls) {
    const text = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(text, /type="(?:digit|number)"/, file + ' should use unified calc-keypad');
  }
});
