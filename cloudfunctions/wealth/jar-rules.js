const { expenses,canonical,couple } = require('./catalog');
const { CashBills } = require('./engine');
const sharedCategories = CashBills.categories.filter(c=>c!=='待分类');

const extraGroups = { 住宿: '住房水电', 会员租用: '通讯订阅' };
function canonPath(path = '') {
  if (!path) return '';
  if (path === '房租' || path === '水电燃气') return '住房水电 / ' + path;
  const norm = canonical(path);
  const [group, sub] = norm.split(' / ');
  const mapped = extraGroups[group] || group;
  return sub ? mapped + ' / ' + sub : mapped;
}

const standard = new Set([...sharedCategories,...Object.entries(expenses).flatMap(([p,subs])=>
  [p,...subs.map(s=>p+' / '+s)])]);
for(const [root,subs] of Object.entries(couple.expense)){
  for(const path of [root,...subs.map(s=>root+' / '+s)]){
    standard.add(path);
    standard.add(canonical(path));
  }
}
const isStandard=path=>standard.has(path)||standard.has(canonical(path));
function select(rules,path='',base='') {
  if (!Array.isArray(rules) || !rules.length) return undefined;
  const exact=path && rules.find(r=>r.paths?.includes(path));
  if (exact) return exact;
  const norm=canonPath(path);
  const isSub=norm.includes(' / ');
  if (norm) {
    const specific=rules.find(r=>r.paths?.some(p=>canonPath(p)===norm));
    if (specific) return specific;
  }
  const rawRoot=path ? path.split(' / ')[0] : '';
  const root=norm ? norm.split(' / ')[0] : '';
  if (rawRoot) {
    const parentExact=rules.find(r=>r.paths?.includes(rawRoot));
    if (parentExact) return parentExact;
  }
  const parent=root && rules.find(r=>r.paths?.some(p=>!p.includes(' / ') && canonPath(p)===root));
  if (['房租','水电燃气'].includes(base)) {
    const baseNorm=canonPath(base);
    return rules.find(r=>r.paths?.some(p=>p===base || canonPath(p)===baseNorm)) || parent;
  }
  if (parent) return parent;
  if (!base || (path && path !== base)) return undefined;
  const baseNorm=canonPath(base);
  return rules.find(r=>r.paths?.some(p=>p===base || canonPath(p)===baseNorm || (!p.includes(' / ') && canonPath(p)===baseNorm.split(' / ')[0])));
}
function validate(raw, validPath) {
  if (!Array.isArray(raw) || raw.length > 180) throw new Error('请检查钱罐数量和格式。');
  const used = new Set(), ids = new Set(), names = new Set();
  return raw.map(item=>{
    const {key,paths,name,cents}=item || {};
    if (typeof key !== 'string' || !/^(custom|living|fixed|repeat)-[\w-]{1,80}$/.test(key) ||
        ids.has(key) || !Array.isArray(paths) || paths.length > 120)
      throw new Error('钱罐已变动，请重新打开。');
    ids.add(key);
    const published=[];
    const publicPaths=Array.isArray(item.published) ? item.published : [];
    if (!validPath && !key.startsWith('custom-')) throw new Error('请选择共同钱罐。');
    for (const path of paths) {
      const custom = !validPath && typeof path==='string' && !standard.has(path) && publicPaths.includes(path) &&
        path.split(' / ').length<=2 && path.split(' / ').every(s=>s.trim() && s===s.trim() && s.length<=32 && !/[/／\u0000-\u001f\u007f]/.test(s));
      if (custom) published.push(path);
      const legal=typeof path==='string' && (validPath ? validPath('e:'+path) : standard.has(path) || custom);
      if (!legal || used.has(path)) throw new Error('同一分类只能关联一个钱罐，请检查分类。');
      used.add(path);
    }
    if (key.startsWith('custom-')) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length>24 || names.has(name.trim()))
        throw new Error('请填写不重复的钱罐名称，最多 24 个字。');
      if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 99999999999) throw new Error('请检查钱罐预算。');
      if (!paths.length) throw new Error('至少选择一个关联分类。');
      const cadence = item.cadence == null || item.cadence === 'month' ? '' : item.cadence;
      if (cadence && !['quarter', 'year'].includes(cadence)) throw new Error('请选择钱罐周期。');
      names.add(name.trim());
      const timeline={};
      if(item.timeline!=null){
        if(typeof item.timeline!=='object'||Array.isArray(item.timeline))throw new Error('预算生效月份无效。');
        for(const [m,n] of Object.entries(item.timeline)){
          if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)||!Number.isSafeInteger(n)||n<=0||n>99999999999)
            throw new Error('请检查分月预算。');
          timeline[m]=n;
        }
      }
      return {key,name:name.trim(),cents,...(cadence&&{cadence}),...(Object.keys(timeline).length&&{timeline}),paths:[...paths],...(published.length && {published})};
    }
    if (!validPath) throw new Error('家庭钱罐仅支持共享分类。');
    return {key,paths:[...paths]};
  });
}
function merge(current=[],incoming=[]) {
  const taken = new Set(current.flatMap(r=>r.paths));
  const result = current.map(r=>({...r,paths:r.paths.slice()}));
  for (const row of incoming) {
    if (current.some(c=>c.key===row.key || (row.name && c.name===row.name))) continue;
    const paths = row.paths.filter(p=>!taken.has(p));
    if (paths.length) result.push({...row,paths});
  }
  return result;
}
function amountAt(r,month){
  if(!r.timeline||!month)return r.cents;
  const next=Object.keys(r.timeline).sort().find(x=>x>month);
  return next?r.timeline[next]:r.cents;
}
function schedule(old,next,month){
  if(!old)return;
  const timeline={...old.timeline};
  if(old.cents!==next.cents){
    for(const m of Object.keys(timeline))if(m>=month)delete timeline[m];
    timeline[month]=amountAt(old,require('./saving-goal').offset(month,-1));
  }
  if(Object.keys(timeline).length)next.timeline=timeline;
}
function cycleRange(cadence, month) {
  const year = month.slice(0, 4);
  if (cadence === 'quarter') {
    const qStart = Math.floor((Number(month.slice(5)) - 1) / 3) * 3 + 1;
    const pad = n => String(n).padStart(2, '0');
    return { start: year + '-' + pad(qStart), end: year + '-' + pad(qStart + 2), months: 3, label: '每季度', short: '每季', span: '本季' };
  }
  if (cadence === 'year') {
    return { start: year + '-01', end: year + '-12', months: 12, label: '每年', short: '每年', span: '本年' };
  }
  return { start: month, end: month, months: 1, label: '每月', short: '', span: '本月' };
}
function monthlyEquivalent(cents, cadence) {
  if (cadence === 'quarter') return Math.round(cents / 3);
  if (cadence === 'year') return Math.round(cents / 12);
  return cents;
}
module.exports={amountAt,schedule,validate,merge,sharedCategories,standard,isStandard,select,canonPath,cycleRange,monthlyEquivalent};
