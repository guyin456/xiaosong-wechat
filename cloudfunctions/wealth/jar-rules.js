// Private books can use custom category paths. A family sees only the common
// categories already carried by a shared payment, never a private category or note.
const { CashBills } = require('./engine');
const sharedCategories = CashBills.categories.filter(c=>c!=='待分类');

function validate(raw, validPath) {
  if (!Array.isArray(raw) || raw.length > 180) throw new Error('请检查钱罐数量和格式。');
  const used = new Set(), ids = new Set(), names = new Set();
  return raw.map(item=>{
    const {key,paths,name,cents}=item || {};
    if (typeof key !== 'string' || !/^(custom|living|fixed|repeat)-[\w-]{1,80}$/.test(key) ||
        ids.has(key) || !Array.isArray(paths) || paths.length > 120)
      throw new Error('钱罐已变动，请重新打开。');
    ids.add(key);
    for (const path of paths) {
      const legal = typeof path === 'string' && (validPath ? validPath('e:'+path) : sharedCategories.includes(path));
      if (!legal || used.has(path)) throw new Error('同一分类只能关联一个钱罐，请检查分类。');
      used.add(path);
    }
    if (key.startsWith('custom-')) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length>24 || names.has(name.trim()))
        throw new Error('请填写不重复的钱罐名称，最多 24 个字。');
      if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 99999999999) throw new Error('请检查钱罐预算。');
      if (!paths.length) throw new Error('至少选择一个关联分类。');
      names.add(name.trim());
      return {key,name:name.trim(),cents,paths:[...paths]};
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
module.exports={validate,merge,sharedCategories};
