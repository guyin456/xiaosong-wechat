import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import theme from '../miniprogram/lib/theme.js';
import accents from '../miniprogram/lib/accents.js';
import catalog from '../miniprogram/lib/catalog.js';
import icons from '../miniprogram/lib/icons.js';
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
  for (const file of paths.filter(path => path.startsWith('assets/categories/') && path.endsWith('.svg'))) {
    const [part,variant] = file.slice('assets/categories/'.length).split('/');
    const color = variant ? part : accents.forIcon(part.slice(0,-4));
    const { base, ink, fill } = accents.tones[color];
    assert.deepEqual(new Set(read(file).match(/#[\da-f]{6}/gi)), new Set([base,ink,fill]), file);
  }
});

test('default subcategories and migrated aliases share the parent color, custom icons take precedence', () => {
  for (const [kind, tree] of [['expense',catalog.expenses],['income',catalog.incomes]]) {
    for (const [parent, children] of Object.entries(tree)) {
      const {base} = accents.tones[icons.tone(parent,kind)];
      const aliases = kind === 'expense' ? catalog.aliases[parent] || [parent] : [parent];
      for (const group of aliases) for (const sub of ['',...children]) {
        const path = sub ? group+' / '+sub : group;
        const src = icons.picture(path,kind);
        assert.ok(read(src.slice(1)).includes(base), path+' / '+src);
      }
    }
  }
  const food = catalog.expenses['餐饮'].map(name => icons.picture('餐饮 / '+name, 'expense'));
  assert.equal(new Set(food).size, food.length);
  const custom = {icons:{'e:爱好':'book','e:餐饮 / 午餐':'heart'}};
  assert.equal(icons.picture('餐饮 / 午餐','expense',custom),icons.url('heart'));
  assert.equal(icons.jarTone(['爱好'],'兴趣',custom),'violet');
  assert.equal(icons.jarTone(['餐饮 / 晚餐','饮食 / 早餐'],'餐费'),'apricot');
  assert.equal(icons.jarTone(['餐饮','交通'],'日常'),'slate');
});

test('spending rank changes do not recolor labels, including categories sharing a hue',()=>{
  const names = ['日用购物','餐饮','医疗健康','交通出行','休闲娱乐','其他','住房水电','学习','宠物','无图标甲','无图标乙'];
  const byName = reverse => Object.fromEntries(pie.distribution(names.map((reportCategory,i)=>({
    reportCategory,cents:reverse ? names.length-i : i+1,reportKind:'expense',
  })),false).slices.map(s=>[s.key,s.color]));
  const normal=byName(false);
  assert.deepEqual(normal,byName(true));
  assert.equal(normal['餐饮'],accents.tones.apricot.mark);
  assert.equal(normal['日用购物'],accents.tones.rose.mark);
  assert.equal(normal['交通出行'],accents.tones.blue.mark);
  assert.equal(new Set(Object.values(normal)).size,names.length);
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
