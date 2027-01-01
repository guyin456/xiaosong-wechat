const { CashBills } = require('./engine');
const { emptyCatalog, validPath } = require('./journal');
const { isQing, qingDetails } = require('./history');

const {aliases,tree:catalogTree,fallback:displayGroup} = require('./catalog');
const prefix = kind => kind === 'income' ? 'i:' : 'e:';
const parent = path => path.split(' / ')[0];
function preferred(entries) {
  const names = new Set();
  for (const row of entries) if (isQing(row) && row.kind !== 'income') names.add(parent(original(row)));
  const result = new Map();
  for (const [standard, labels] of Object.entries(aliases)) {
    const name = labels.find(label => names.has(label));
    if (name) result.set(standard,name);
  }
  return result;
}
function standardPath(name) {
  return ['房租','水电燃气'].includes(name) ? '住房水电 / ' + name : name;
}
function fixedPath(name,catalog) {
  for (const [label,subs] of Object.entries(catalogTree('expense',catalog))) {
    const sub = subs.find(s => name === s || (s.length >= 2 && name.endsWith(s)));
    if (sub) return label + ' / ' + sub;
  }
  const resolved = CashBills.categorize(name);
  return resolved === '待分类' ? '' : displayGroup(resolved,catalog) || standardPath(resolved);
}
// The base category remains suitable for matching, jars, sharing and the model.
// Never send a private label as the category in any of these data flows.
function base(path, note = '',catalog) {
  if (!path) {
    const inferred=CashBills.categorize(note);
    return require('./category-library').canSuggest(catalog,'expense',standardPath(inferred)) ? inferred : '待分类';
  }
  const [main,sub] = path.split(' / ');
  if (['房租','水电燃气'].includes(sub)) return sub;
  if(main==='住宿')return ['水费','电费','燃气'].includes(sub)?'水电燃气':'住房水电';
  if(main==='会员租用'||main==='日常'&&sub==='话费')return '通讯订阅';
  if(main==='日常')return sub==='手续费'?'其他':'日用购物';
  if (main==='旅行度假') return '休闲娱乐';
  if (main==='美容个护') return '日用购物';
  if (main==='宠物' || main==='育儿' || main==='金融保险') return '其他';
  if (CashBills.categories.includes(main)) return main;
  for (const [key,labels] of Object.entries(aliases)) if (labels.includes(main)) return key;
  if (/吃喝|饮食|食品|三餐|伙食/.test(main)) return '餐饮';
  if (/出行|交通/.test(main)) return '交通出行';
  if (/购物|衣服|服饰|日用/.test(main)) return '日用购物';
  if (/娱乐|旅行/.test(main)) return '休闲娱乐';
  if (/医疗|健康/.test(main)) return '医疗健康';
  const resolved = CashBills.categorize(path);
  return resolved === '待分类' ? '其他' : resolved;
}
// Earlier versions saved [book · main / sub · payment] in the description.
// Read this in place without rewriting historical transactions or their keys.
function original(row) {
  if (!isQing(row)) return '';
  const name = qingDetails(row).category;
  return name !== '待分类' && validPath(prefix(row.kind) + name) ? name : '';
}
function annotate(rows, catalog = emptyCatalog(),tools) {
  const names = catalog.preset==='couple'?new Map():preferred(rows);
  const originals = new Map(), refunds = [];
  for (const row of rows) {
    const key = row.manualId ? 'manual:' + row.manualId : row.key;
    const tag = catalog.tags[row.key] || catalog.tags[key];
    const kind = ['review','transfer','duplicate'].includes(row.reportKind) ? row.kind : row.reportKind;
    const learned=tools?.rules&&!tag&&!row.chosenCategory&&['expense','income'].includes(kind)
      ?require('./finance-tools').rule(tools,row.merchant||row.note,kind):'';
    const custom=tag?.startsWith(prefix(kind))?tag.slice(2):learned&&require('./category-library').canSuggest(catalog,kind,learned)?learned:'';
    const imported = !row.chosenCategory && !row.manualId && prefix(kind) === prefix(row.kind) ? original(row) : '';
    if (custom && kind !== 'income') row.reportCategory = base(custom);
    const standard = displayGroup(row.reportCategory,catalog) || standardPath(row.reportCategory);
    const primary = parent(standard);
    const fallback = (names.get(primary) || primary) + standard.slice(primary.length);
    // Fill an unlabelled expense without overwriting imported or corrected paths.
    const inferred=(kind==='expense'||kind==='income'&&catalog.preset==='couple') && !custom && !imported && !row.chosenCategory &&
      require('./bookkeeping').category(row.overrideNote || row.manualNote || row.note ||
        [row.merchant,row.description].filter(Boolean).join(' '),kind,catalog,row.date);
    const compatible=inferred && (kind==='income' || row.reportCategory==='待分类' || row.reportCategory==='其他' || base(inferred)===row.reportCategory);
    if (compatible && kind!=='income') {
      if (inferred!==fallback) row.inferredCategory=true;
      row.reportCategory=base(inferred);
    }
    row.categoryPath = custom || imported || (compatible && inferred) || (kind === 'income' ? '其他收入' : fallback);
    row.categoryGroup = parent(row.categoryPath);
    row.icon = require('./icons').picture(row.categoryPath,kind,catalog);
    if (row.reportKind === 'expense' || row.returnedCents) originals.set(row.key,row);
    if (row.refundOf != null) {
      if (row.refundOf && !custom) refunds.push({row,order:row.refundOf});
      continue;
    }
    if (!row.order) continue;
    const order = 'order:' + row.source + ':' + row.order;
    if (row.reportKind === 'expense') {
      const prior = originals.get(order);
      originals.set(order,prior === undefined || prior?.categoryPath === row.categoryPath ? row : null);
    } else if (row.reportKind === 'refund' && !row.chosenCategory && !custom && !imported) {
      refunds.push({row,order});
    }
  }
  for (const {row,order} of refunds) {
    const paid = originals.get(order);
    if (!paid) continue;
    row.icon = paid.icon;
    row.categoryGroup = paid.categoryGroup;
    row.categoryPath = paid.categoryPath;
    row.reportCategory = paid.reportCategory;
  }
}
function tag(book, key, kind, path) {
  if (!path && !book.catalog) return;
  const catalog = book.catalog || (book.catalog = emptyCatalog());
  if (!path) delete catalog.tags[key];
  else catalog.tags[key] = prefix(kind) + path;
}
function catalogView(kind, entries, catalog = emptyCatalog()) {
  const tree = new Map();
  const code = prefix(kind);
  const hidden = new Set(catalog.hidden);
  function insert(path) {
    const [main, sub] = path.split(' / ');
    if (!main) return;
    if (!tree.has(main)) tree.set(main,new Set());
    if (sub) tree.get(main).add(sub);
  }
  if (catalog.preset === 'couple') {
    for (const [label, subs] of Object.entries(catalogTree(kind,catalog))) {
      insert(label);
      for (const sub of subs) insert(label + ' / ' + sub);
    }
    for (const path of catalog.added) if (path.startsWith(code)) insert(path.slice(2));
  } else {
    for (const row of entries) if (isQing(row) && prefix(row.kind) === code) insert(original(row));
    for (const path of [...catalog.added,...Object.values(catalog.tags)]) if (path.startsWith(code)) insert(path.slice(2));
    const names = kind === 'income' ? new Map() : preferred(entries);
    for (const [label, subs] of Object.entries(catalogTree(kind,catalog))) {
      const main = names.get(label) || label;
      insert(main);
      for (const sub of subs) insert(main + ' / ' + sub);
    }
  }
  const item = (name,path) => ({ name, path, hidden:hidden.has(code + path) });
  const nodes=Array.from(tree, ([main,subs]) => ({ ...item(main,main),
    children:Array.from(subs, name => item(name,main + ' / ' + name)) }));
  return require('./category-order').layout(nodes,kind,entries,catalog);
}
function groups(kind,entries,catalog) {
  return catalogView(kind,entries,catalog).groups;
}
function open(kind, current, pick, changed) {
  wx.navigateTo({ url:'/pages/categories/index?pick=1&kind=' + (kind === 'income' ? 'income' : 'expense') +
    '&current=' + encodeURIComponent(current || ''), events:{ pick, ...(changed && { changed }) } });
}
module.exports = { prefix, parent, standardPath, fixedPath, base, original, annotate, tag, catalogView, groups, open };
