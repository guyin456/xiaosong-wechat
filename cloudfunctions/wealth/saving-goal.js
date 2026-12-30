// One goal per book. Only explicit monthly confirmations count towards the goal.
const {CashPlan}=require('./engine');
const validMonth=value=>typeof value==='string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const index=m=>Number(m.slice(0,4))*12+Number(m.slice(5))-1;
const validAmount=cents=>Number.isSafeInteger(cents) && cents>=0 && cents<=100000000000;
function offset(month,delta) {
  const n=index(month)+delta;
  return Math.floor(n/12)+'-'+String(n%12+1).padStart(2,'0');
}
function validate(raw,legacy=false) {
  const {name,cents,start,end,opening,reviews}=raw||{};
  if (typeof name!=='string' || !name.trim() || name.length>32 || !validAmount(cents) || !cents)
    throw new Error('请填写目标名称和大于零的目标金额。');
  const goal={name:name.trim(),cents};
  if (legacy && [start,end,opening,reviews].every(v=>v===undefined)) return goal;
  if (![start,end].every(validMonth) || start>end || index(end)-index(start)>=120)
    throw new Error('结束月份不能早于开始月份，计划最长 10 年。');
  if (!validAmount(opening)) throw new Error('请检查期初存款金额。');
  Object.assign(goal,{start,end,opening});
  if (reviews!==undefined) {
    if (!reviews || typeof reviews!=='object' || Array.isArray(reviews)) throw new Error('请检查存款核对记录。');
    goal.reviews={};
    const today=CashPlan.today().slice(0,7);
    for (const [month,value] of Object.entries(reviews)) {
      if (!validMonth(month) || month>today || !validAmount(value)) throw new Error('核对月份或金额无效。');
      if (month<start || month>end) throw new Error('计划日期需包含已核对的月份，请先撤回相应月份的核对。');
      goal.reviews[month]=value;
    }
  }
  if(raw.snapshots){
    goal.snapshots={};
    for(const [month,n] of Object.entries(raw.snapshots)){
      if(!validMonth(month)||!Number.isSafeInteger(n))throw new Error('请检查核对记录。');
      if(goal.reviews?.[month]!=null)goal.snapshots[month]=n;
    }
  }
  return goal;
}
function change(current,action,legacy=false) {
  if (action.type==='goal') {
    // Editing metadata (including on an older client) never replaces confirmations.
    if (current?.start) {
      const {name,cents,start=current.start,end=current.end,opening=current.opening}=action;
      return validate({name,cents,start,end,opening,reviews:current.reviews,snapshots:current.snapshots});
    }
    return validate(action,legacy);
  }
  if (action.type!=='reviewGoal' || !current?.start) throw new Error('请先设置存钱目标和月份。');
  const {month,cents}=action;
  if (!validMonth(month) || month<current.start || month>current.end || month>CashPlan.today().slice(0,7))
    throw new Error('只能核对计划期内已到的月份。');
  const reviews={...current.reviews};
  if (cents===null) delete reviews[month];
  else reviews[month]=cents;
  const snapshots={...current.snapshots};
  if(cents===null||action.snapshot==null)delete snapshots[month];
  else snapshots[month]=action.snapshot;
  return validate({...current,reviews,...((current.snapshots||action.snapshot!=null)&&{snapshots})});
}
module.exports={change,validate,validMonth,index,offset};
