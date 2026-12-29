// These cards are generated from a personal plan, not from catalog.jars.
// Removing only their category bindings would recreate them on every render.
const fixed=require('./fixed');
const jars=require('./jars');
function remove(state,def,existing) {
  const {key,annual,rule}=def;
  if (key==='living-rest' || key.startsWith('custom-')) throw new Error('请选择一个预算项目。');
  const settings=state.profile?.settings;
  let next, removed;
  if (annual && settings) {
    const annualExpenses=settings.annualExpenses.filter(item=>item.id!==annual.id);
    next={profile:{...state.profile,settings:{...settings,annualExpenses}},starter:null};
    removed=item=>item.kind==='bill' && item.id===annual.id;
  } else {
    const source=fixed.list(state).find(item=>{
      if (!rule) return item.kind==='living_fixed' && key==='living-'+item.id;
      const id=item.kind==='living_fixed' ? 'living-'+item.id : item.id;
      return id===rule.id && item.name===rule.name;
    });
    if (source) next=fixed.change(state,source.key,null);
    else if (settings && key.startsWith('living-')) {
      const id=key.slice(7);
      const livingItems={...settings.livingItems};
      delete livingItems[id];
      next={profile:{...state.profile,settings:{...settings,livingItems}},starter:null};
      removed=item=>item.kind==='living_daily' && item.id===id;
    }
  }
  if (!next || jars.definitions(jars.settingsFor(next)).some(item=>item.key===key))
    throw new Error('预算已更新，请重新打开钱罐。');
  const agent=fixed.refreshAgent(existing,state,next);
  if (removed) agent.draft.items=agent.draft.items.filter(item=>!removed(item));
  return {...next,agent};
}
module.exports={remove};
