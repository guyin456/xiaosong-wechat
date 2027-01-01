// Only the private sibling lists in catalog.order leave the device. Build
// frequency and search hints from reconciled rows, never raw import batches.
const {CashPlan}=require('./engine');
const {canonical}=require('./catalog');
const {category}=require('./bookkeeping');
const code=kind=>kind==='income'?'i:':'e:';
function key(kind,parent='') { return code(kind)+parent; }

function arrange(items,manual,fixedOrder=false) {
  if (manual?.length) {
    const rank=new Map(manual.map((name,i)=>[name,i]));
    return items.slice().sort((a,b)=>(rank.get(a.name)??manual.length)-(rank.get(b.name)??manual.length) || a.origin-b.origin);
  }
  if (fixedOrder) return items.slice().sort((a,b)=>a.origin-b.origin);
  return items.slice().sort((a,b)=>b.count-a.count || b.latest.localeCompare(a.latest) || a.origin-b.origin);
}
function layout(groups,kind,rows,catalog,today=CashPlan.today()) {
  const order=catalog?.order || {};
  const index=new Map(), aliases=new Map();
  const add=node=>{
    const value={...node,origin:index.size,count:0,latest:'',direct:0,directLatest:''};
    index.set(value.path,value);
    if (kind!=='income') {
      const name=canonical(value.path);
      aliases.set(name,aliases.has(name)?null:value);
    }
    return value;
  };
  const tree=groups.map(g=>{
    const parent=add(g);
    parent.children=g.children.map(child=>add({...child,hidden:g.hidden || child.hidden}));
    return parent;
  });
  const find=path=>index.get(path) || aliases.get(canonical(path));
  const recent=new Date(today+'T00:00:00Z');
  recent.setUTCDate(recent.getUTCDate()-89);
  const start=recent.toISOString().slice(0,10);
  let active=false;
  const history=[];
  for (const row of rows) {
    if (row.reportKind!==kind || !row.date || row.date>today || !(row.cents>0) ||
        row.returnedCents>=row.cents || !row.categoryPath) continue;
    if (row.categoryPath==='其他收入' || row.categoryPath==='其他' || row.categoryPath==='待分类') continue;
    const item=find(row.categoryPath);
    if (!item || item.hidden) continue;
    if (row.date>=start) active=true;
    history.push({item,row});
  }
  function count(item,date) {
    item.count++;
    if (date>item.latest) item.latest=date;
  }
  const samples=[];
  for (const {item,row} of history) {
    if (active && row.date<start) continue;
    count(item,row.date);
    item.direct++;
    if (row.date>item.directLatest) item.directLatest=row.date;
    if (item.path!==item.name) count(index.get(item.path.split(' / ')[0]),row.date);
    samples.push({path:item.path,terms:[row.overrideNote||row.manualNote||row.note,row.merchant].filter(Boolean).join(' ').toLowerCase()});
  }
  const quick=[...index.values()].filter(i=>i.direct>0)
    .sort((a,b)=>b.direct-a.direct || b.directLatest.localeCompare(a.directLatest))
    .slice(0,5).map(({path,name})=>({path,name,group:path===name?'一级分类':path.split(' / ')[0]}));
  const fixedOrder=catalog?.preset==='couple';
  for (const g of tree) g.children=arrange(g.children,order[key(kind,g.path)],fixedOrder);
  // The picker searches familiar notes and merchants only as a fallback.
  // Nothing in this index is written back as a new classification rule.
  function search(query) {
    const hits=new Set();
    if (query.length<2) return hits;
    for (const sample of samples) if (sample.terms.includes(query)) hits.add(sample.path);
    if (hits.size) return hits;
    const suggested=category(query,kind,catalog);
    const match=suggested && find(suggested);
    if (match && !match.hidden) hits.add(match.path);
    return hits;
  }
  return {groups:arrange(tree,order[key(kind)],fixedOrder),quick,search,period:active?'近 90 天':'历史'};
}
function save(catalog,kind,parent,names) {
  const list=key(kind,parent);
  const order=catalog.order || (catalog.order={});
  if (!names) { delete order[list]; return; }
  // Leave removed items in their old slots so restoring them is reversible.
  const visible=new Set(names), result=names.slice();
  for (const [i,name] of (order[list]||[]).entries()) if (!visible.has(name)) result.splice(i,0,name);
  order[list]=result;
}
module.exports={key,arrange,layout,save};
