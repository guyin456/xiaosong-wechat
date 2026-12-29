import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import theme from '../miniprogram/lib/theme.js';
import pie from '../miniprogram/statements/pie.js';

const root = new URL('../miniprogram/', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('navigation, category art and controls follow the global palette', () => {
  const { window } = JSON.parse(read('app.json'));
  assert.equal(window.navigationBarBackgroundColor, theme.paper);
  assert.equal(window.backgroundColor, theme.paper);
  assert.match(read('app.wxss'), /@import "\.\/theme\.wxss"/);
  const paths = readdirSync(root, { recursive: true });
  for (const file of paths.filter(path => /\.(?:wxss|wxml)$/.test(path) && path !== 'theme.wxss')) {
    assert.doesNotMatch(read(file), /#[\da-f]{6,8}\b/i, file);
  }
  const paints = new Set([theme.primary, theme.mist, theme.glass]);
  for (const file of paths.filter(path => path.startsWith('assets/categories/') && path.endsWith('.svg'))) {
    assert.deepEqual(new Set(read(file).match(/#[\da-f]{6}/gi)), paints, file);
  }
});

function luminance(hex) {
  const linear = hex.slice(1).match(/../g).map(channel => {
    const c = parseInt(channel, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return linear[0]*0.2126 + linear[1]*0.7152 + linear[2]*0.0722;
}
test('amounts, labels and action text remain readable on both ends of the summary gradient', () => {
  for (const [text, background] of [
    ['ink','paper'], ['muted','paper'], ['muted','surface'],
    ['primary','surface'], ['primary','soft'], ['surface','primary'],
    ['deep','valley'], ['deep','sky'], ['caption','valley'], ['caption','sky'],
    ['danger','alert'], ['warning','attention'],
  ]) {
    const a = luminance(theme[text]), b = luminance(theme[background]);
    assert.ok((Math.max(a,b)+0.05) / (Math.min(a,b)+0.05) >= 4.5, text + ' / ' + background);
  }
});

test('larger charts keep distinct segment colors and category hit targets', () => {
  const rows = Array.from({length:24}, (_, i) => ({reportCategory:'类别'+i, reportKind:'expense', cents:100+i}));
  const { slices } = pie.distribution(rows, false);
  assert.equal(new Set(slices.map(s => s.color)).size, rows.length);
  for (const s of slices) {
    const angle = (s.start + s.end) * Math.PI;
    assert.equal(pie.hit(slices, .8*Math.sin(angle), -.8*Math.cos(angle)).key, s.key);
    assert.match(s.color,/^#[0-9a-f]{6}$/i);
  }
});
