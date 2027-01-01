// The journal stores paths on transactions. Removing a menu item must never
// rename a transaction or release a budget that already uses it.
const {canonical,expenses,incomes}=require('./catalog');
const prefix=kind=>kind==='income'?'i:':'e:';
const below=(path,root)=>path===root || path.startsWith(root+' / ');
function preset(path,kind,catalog) {
  if(catalog?.preset==='couple'){
    const [main,sub]=path.split(' / '),items=require('./catalog').tree(kind,catalog)[main];
    return Array.isArray(items)&&(!sub||items.includes(sub));
  }
  const [parent,child]=(kind==='income'?path:canonical(path)).split(' / ');
  const items=(kind==='income'?incomes:expenses)[parent];
  return Array.isArray(items) && (!child || items.includes(child));
}
function unavailable(catalog,kind,path) {
  if (!path || !catalog?.hidden?.length) return false;
  const code=prefix(kind);
  return catalog.hidden.some(key=>key.startsWith(code) && below(path,key.slice(2)));
}
// A migrated group may be named "餐饮美食" while the recognizer says "餐饮".
function canSuggest(catalog,kind,path) {
  if (unavailable(catalog,kind,path)) return false;
  if (kind==='income' || !catalog?.hidden?.length) return true;
  const normalized=canonical(path);
  return !catalog.hidden.some(key=>key.startsWith('e:') && below(normalized,canonical(key.slice(2))));
}
function removal({kind,path,groups,book,rows,shared=[]}) {
  const code=prefix(kind), root=code+path;
  const group=groups.find(g=>g.name===path.split(' / ')[0]);
  if (!group || group.hidden || !(group.path===path || group.children.some(s=>s.path===path && !s.hidden)))
    throw new Error('分类已变动，请重新打开。');
  const children=group.path===path?group.children.filter(s=>!s.hidden).length:0;
  const catalog=book.catalog;
  const normalized=canonical(path);
  const touches=row=>below(row.categoryPath||'',path) ||
    (row.inferredCategory && below(canonical(row.categoryPath),normalized));
  const count=rows.filter(r=>prefix(r.reportKind==='review'?r.kind:r.reportKind)===code && touches(r)).length;
  const jars=kind==='income'?[]:(catalog?.jars||[]).filter(j=>j.paths.some(p=>below(p,path)));
  const publicUse=kind!=='income' && shared.some(j=>j.paths.some(p=>below(p,path)));
  const affected=Object.values(catalog?.tags||{}).some(p=>below(p,root));
  const keep=preset(path,kind,catalog) || count>0 || affected || jars.length>0 || publicUse ||
    !catalog?.added?.some(p=>below(p,root));
  const details=[
    children ? '同时删除 '+children+' 个二级分类。' : '',
    count ? '保留 '+count+' 笔历史记录及原分类。' : '历史记录不变。',
    jars.length ? '保留 '+jars.length+' 个钱罐的原有关联。' : '',
    publicUse ? '家庭共同钱罐不变。' : '',
    keep ? '可在「已移除」中恢复。' : '',
  ].join('');
  function apply(next) {
    // When a parent is archived, its children remain underneath it for
    // restoration. An unused custom branch can be removed outright.
    next.added=next.added.filter(p=>keep ? p!==root : !below(p,root));
    if (keep) {
      if (!next.hidden.includes(root)) next.hidden.push(root);
    } else {
      next.hidden=next.hidden.filter(p=>!below(p,root));
      if (next.order) {
        const [parent,child]=path.split(' / ');
        const list=code+(child?parent:'');
        if (next.order[list]) next.order[list]=next.order[list].filter(name=>name!==(child||parent));
        if (!child) delete next.order[root];
      }
      for (const key of Object.keys(next.icons||{})) if (below(key,root)) delete next.icons[key];
    }
    // Materialize only inferred subcategories whose label would disappear.
    // Imported labels and manual choices already have a permanent source.
    for (const row of rows) {
      if (!row.inferredCategory || code!=='e:' || !touches(row)) continue;
      const key=row.manualId ? 'manual:'+row.manualId : row.key;
      if (!next.tags[key]) next.tags[key]=code+row.categoryPath;
    }
  }
  return {details,apply};
}
function restore(catalog,code) {
  catalog.hidden=catalog.hidden.filter(p=>p!==code);
  const kind=code.startsWith('i:')?'income':'expense';
  if (!preset(code.slice(2),kind,catalog) && !catalog.added.includes(code)) catalog.added.push(code);
}
module.exports={removal,restore,unavailable,canSuggest};
