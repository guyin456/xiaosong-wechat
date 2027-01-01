// Keep money, account, date and permissions deterministic. A model can only
// help name an expense; it never supplies the amount or authorizes a write.
const {CashPlan,CashBills}=require('./engine');
const {expenses,incomes}=require('./catalog');
const {calculate}=require('./amount');
const {canSuggest}=require('./category-library');
const expenseHints=[
  [/红包|压岁钱/,'人情往来 / 红包'],[/份子钱|随礼/,'人情往来 / 随礼'],
  [/鲜花|花束|买花|束花|捧花|康乃馨|玫瑰|礼物|礼品|送礼/,'人情往来 / 礼物'],
  [/咖啡|瑞幸|星巴克/,'餐饮 / 咖啡'],[/奶茶|茶百道|霸王茶姬/,'餐饮 / 奶茶'],
  [/外卖|饿了么/,'餐饮 / 外卖'],[/聚餐|聚会吃饭/,'餐饮 / 聚餐'],
  [/早餐|早饭|早点/,'餐饮 / 早餐'],[/午餐|午饭|中饭|中餐/,'餐饮 / 午餐'],[/晚餐|晚饭/,'餐饮 / 晚餐'],
  [/打车|网约车|滴滴|出租车/,'交通出行 / 打车'],[/火车票|动车/,'交通出行 / 高铁'],
  [/充话费/,'通讯订阅 / 话费'],[/租金/,'住房水电 / 房租'],[/买药/,'医疗健康 / 药品'],
  [/母亲节|父亲节|生日礼|纪念日礼/,'人情往来 / 礼物'],
  [/车险|交强险/,'金融保险 / 车险'],[/给爸妈|孝敬|赡养/,'人情往来 / 孝敬父母'],
];
const subs=table=>Object.entries(table).flatMap(([group,items])=>items.map(name=>[name,group+' / '+name]))
  .sort((a,b)=>b[0].length-a[0].length);
const expenseSubs=subs(expenses), incomeSubs=subs(incomes);
const couple=require('./catalog').couple;
const defaultSubs={income:subs(couple.income),expense:subs(couple.expense)};
function coupleCategory(note,kind,date){
  const income=kind==='income';
  const exact=defaultSubs[kind]?.find(([name])=>note.toLowerCase().includes(name.toLowerCase()));
  const root=income?'income':'expense';
  if(income){
    if(exact)return exact[1];
    if(/年终/.test(note))return '主业收入 / 年终';
    if(/工资|薪水/.test(note))return '主业收入 / 月薪';
    if(/报销/.test(note))return '报销 / '+(/医保/.test(note)?'医保报销':'其他报销');
    return '';
  }
  const hints=[
    [/夫妻|约会|老婆|老公/,/礼物|鲜花|买花|玫瑰/.test(note)?'购物 / 礼物（仅限夫妻俩）':/吃好的|大餐|聚餐|约会吃饭/.test(note)?'餐饮 / 夫妻俩出去吃好的':''],
    [/长辈.*红包|小孩.*红包|压岁钱/,'人情 / 长辈&小孩红包'],[/红包/,'人情 / 日常红包'],
    [/母亲节|父亲节|鲜花|礼物|礼品|送礼/,'人情 / 礼物'],[/份子钱/,'人情 / 随礼'],
    [/买菜|食材|柴米油盐|代餐/,'餐饮 / 食材（日常食材、柴米油盐、代餐等）'],
    [/瑞幸|星巴克|咖啡/,'餐饮 / 咖啡'],[/茶百道|霸王茶姬|奶茶/,'餐饮 / 奶茶'],
    [/网约车|滴滴|出租车/,'交通 / 打车'],[/公交|地铁/,'交通 / 公交地铁'],[/单车/,'交通 / 共享单车'],
    [/机票/,'交通 / 飞机'],[/动车/,'交通 / 高铁'],[/买药/,'医疗 / 药品'],[/租金/,'住宿 / 房租'],
    [/api计费|api调用|ai调用|(?:claude|gpt|deepseek)\s*api|调用费|token费用/i,'会员租用 / AI调用（API计费）'],
    [/chatgpt|claude|ai订阅/i,'会员租用 / AI订阅'],[/家具|家电|电器|数码配件/,exact?.[1]||'购物 / 电器'],
  ];
  for(const [pattern,path] of hints)if(path&&pattern.test(note))return path;
  if(exact)return exact[1];
  const meal=/早饭|早餐|早点/.test(note)?'早餐':/午饭|午餐|中餐|中饭/.test(note)?'午餐':/晚餐|晚饭/.test(note)?'晚餐':'';
  if(meal){
    const weekend=[0,6].includes(new Date(date+'T00:00:00Z').getUTCDay());
    if(!weekend)return '餐饮 / 工作日'+meal;
    return /外卖|饿了么|美团外送/.test(note)?'餐饮 / 周末'+meal+'（仅外卖）':'餐饮';
  }
  const base=CashBills.categorize(note);
  return require('./catalog').fallback(base,{preset:'couple'})||(couple[root][base]?base:'');
}
function category(note,kind='expense',catalog,date=CashPlan.today()) {
  if (!note) return '';
  const income=kind==='income', prefix=income?'i:':'e:';
  const visible=path=>canSuggest(catalog,kind,path);
  const custom=(catalog?.added || []).filter(path=>path.startsWith(prefix)).map(p=>p.slice(2))
    .filter(path=>visible(path) && path.split(' / ').pop().length>=2 && note.includes(path.split(' / ').pop()));
  if (custom.length===1) return custom[0];
  if(catalog?.preset==='couple'){
    const path=coupleCategory(note,kind,date);
    return path&&visible(path)?path:'';
  }
  if (!income) {
    for (const [re,path] of expenseHints) if (re.test(note) && visible(path)) return path;
  }
  const match=(income?incomeSubs:expenseSubs).find(([word,path])=>word.length>=2 && note.includes(word) && visible(path));
  if (match) return match[1];
  if (income) return /工资|薪水/.test(note) && visible('工资 / 月薪') ? '工资 / 月薪' : '';
  const base=CashBills.categorize(note);
  return base!=='待分类' && visible(base) ? base : '';
}
const clean=text=>String(text||'').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase();
const special=[
  ['母亲节',/妈妈|老妈|母亲|婆婆|岳母|丈母娘/,4,2],
  ['父亲节',/爸爸|老爸|父亲|公公|岳父|老丈人/,5,3],
];
function nearHoliday(date,month,week) {
  if (!CashPlan.validDay(date || '')) return false;
  const year=Number(date.slice(0,4));
  const first=new Date(Date.UTC(year,month,1));
  const day=1+(7-first.getUTCDay())%7+7*(week-1);
  const offset=(Date.parse(date+'T00:00:00Z')-Date.UTC(year,month,day))/86400000;
  return offset>=-7 && offset<=1;
}
// A named annual event can span several categories. Do not route arbitrary
// gifts, a relative's allowance, or every transaction in the due month to it.
function annualMatcher(defs) {
  const holidays=/春节|端午节|中秋节|元宵节|清明节|国庆节|情人节|七夕|元旦|儿童节|教师节|重阳节|结婚纪念日|结婚周年/;
  const events=defs.filter(d=>d.annual || d.rule?.interval===12).map(d=>({
    key:d.key, name:clean(d.name).replace(/(?:年度预算|年度费用|预算|开销|费用|备用金)$/,''),
    occasion:clean(d.name).match(holidays)?.[0], start:d.annual?.reserveFrom || '',
  })).filter(d=>d.name.length>=2);
  if (!events.length) return ()=>null;
  return row=>{
    const parts=[row.manualNote,row.overrideNote,row.note,row.merchant,row.description].filter(Boolean).map(clean);
    const group=clean(row.categoryPath?.split(' / ')[0] || row.categoryGroup || row.reportCategory);
    const sub=clean(row.categoryPath?.split(' / ').pop());
    if (sub) parts.push(sub);
    const text=parts.join(' ');
    if (!text && !group) return null;
    const hits=events.filter(d=>{
      if (row.date && d.start && row.date.slice(0,7)<d.start.slice(0,7)) return false;
      if (text.includes(d.name) || d.name===group) return true;
      if (d.occasion && text.includes(d.occasion)) {
        if (/车票|机票|路费/.test(d.name)) return /票|高铁|火车|航班|路费/.test(text);
        if (/红包|礼品|礼物/.test(d.name)) return /红包|礼品|礼物|送礼|压岁钱|鲜花|花束/.test(text);
        return true;
      }
      for (const [label,person,month,week] of special) {
        if (!d.name.includes(label)) continue;
        if (text.includes(label)) return true;
        if (!/生活费|赡养|生日|医药|住院|看病|父亲节|母亲节/.test(text) &&
            person.test(text) && /鲜花|买花|束花|捧花|康乃馨|花束|礼物|礼品|红包/.test(text) &&
            nearHoliday(row.date,month,week)) return true;
      }
      if (/车险|汽车保险/.test(d.name) && /车险|交强险|汽车保险/.test(text)) return true;
      if (/生日/.test(d.name) && /生日/.test(text)) return special.some(([,person])=>person.test(d.name) && person.test(text));
      return false;
    });
    if (hits.length===1) return hits[0].key;
    const exact=hits.filter(d=>text.includes(d.name));
    return exact.length===1 ? exact[0].key : null;
  };
}
const command=/^(?:小松|请|麻烦|，|,|\s)*(?:(?:帮我|给我|帮忙)?\s*(?:记一笔|记笔|记账|记一下|记录一笔|记个账|记下)|(?:帮我|给我|帮忙)记(?!得|住|录))[，,：:\s]*/;
const notPayment=/[?？]|如果|假如|假设|例如|比如|举例|要是|是否|多少|怎么|为何|为什么|可以|能否|能不能|计划|打算|预计|预算|准备|要买|想买|待付|下周|明天|后天|明年|提醒|每[年月周天季]|固定开|存款|存钱|目标|统计|合计|总共|一共|复盘|分析|比较|查询|查一下|调整|更改|修改|撤销|冲销|不记|不用|不要|没[有付花买]|未[付买]|取消|还款|借款|借给|转账|转入|转出|还信用卡|退款|退回|报销|充值余额|剩余|余额|大约|大概|左右|省了|优惠|打折|变成|还剩|年薪|月薪|每笔|每次|月租|能省|上次|上周|上月|上个月|上星期|去年|[上下]季度|年度|最近|本月|这个月|本周|这周|这月|前几天|前些天|以后|将来|明日|下个月|下月|昨天之前|不想|不需要|没花|别记|不[是要]|建议|合理|应该|还要|值不值|未支付|付没付|是不是|不买|不付|不用记|没记错|先别|还没|不能|下次|不需要记|撤回|多少钱|记得|能记|去年|吗[啊呀呢。！!]?$/;
function parse(text,today=CashPlan.today(),catalog) {
  const raw=text.normalize('NFKC').trim()
    .replace(/(?:[,\s]*)(?:记入|记到|算入|算到|归入|归到|走)(?:我的)?(?:年度)?([^,。\d]{2,18}?)(?:年度)?预算[。!]?$/,' $1');
  const explicit=command.test(raw);
  const unclear=explicit ? {issue:'请写清一笔已发生的收支。预算、退款和转账请单独处理。'} : null;
  if (raw.length>120 || notPayment.test(raw)) return unclear;
  let body=raw.replace(command,'').trim();
  if (/记一笔|记账|记下|记笔|记录一笔|假设|要花|将要|会花|还未|先不|别帮|别再|请勿|勿记|删掉|删除|没买|没吃|不算|尚未|下单前|昨晚之前/.test(body)) return unclear;
  if (/[$€£₩]|美金|美元|港币|港元|日元|日币|欧元|英镑|韩元|台币|新币|新加坡元|新元|泰铢|澳元|加元|外币|USD|HKD|JPY|EUR|GBP|SGD|AUD|CAD|KRW|THB/i.test(body))
    return explicit ? {issue:'请按实际支付的人民币金额记账。'} : null;
  body=body.replace(/昨晚|昨早/g,'昨天').replace(/今晚|今早/g,'今天');
  let date=today;
  const dates=body.match(/(?:20\d\d[-年/.])?\d{1,2}[-月/]\d{1,2}[日号]?|今天|昨日|昨天|前天|今日/g)||[];
  if (dates.length>1) return unclear;
  if (dates.length) {
    const tag=dates[0];
    if (/昨天|昨日|前天/.test(tag)) {
      const day=new Date(today+'T00:00:00Z');
      day.setUTCDate(day.getUTCDate()-(tag==='前天'?2:1));
      date=day.toISOString().slice(0,10);
    } else if (/\d/.test(tag)) {
      const parts=tag.match(/\d+/g);
      if (parts.length===2) parts.unshift(today.slice(0,4));
      date=parts.map(n=>n.padStart(2,'0')).join('-');
      if (!CashPlan.validDay(date) || date>today) return explicit ? {issue:'请填写今天或之前的有效日期。'} : null;
    }
    body=body.replace(tag,'');
  }
  const privateOnly=/仅个人|仅自己|不共享|不同步|只记个人/.test(body);
  body=body.replace(/仅个人|仅自己|不共享|不同步|只记个人/g,'').trim();
  if (/家庭账本|同步|共享|家里账本/.test(body)) return unclear;
  if (/\d\s*[十百千万零一二三四五六七八九两]|[零一二三四五六七八九两十百千万]\d+(?:元|块)/.test(body))
    return explicit ? {issue:'金额请直接写元数，例如 12000 元。'} : null;
  // Dictation often produces Chinese currency and colloquial fractional yuan.
  body=body.replace(/([零一二两三四五六七八九十百千万]+(?:点[零一二三四五六七八九]{1,2})?)(?=元|块)/g,
    (value)=>/^[零一二两三四五六七八九]{2,}/.test(value)?value:String(require('./basic-plan').amount(value)))
    .replace(/(\d+)块([一二三四五六七八九\d])(?![\d零一二三四五六七八九])/g,(_,yuan,jiao)=>
      yuan+'.'+(/\d/.test(jiao)?jiao:'零一二三四五六七八九'.indexOf(jiao))+'元');
  const values=body.match(/\d+(?:\.\d+)?/g)||[];
  if (values.length!==1 || /[-+×÷*/%]|\d[万千百年月日点时个份斤件次杯天折号岁张笔角分]|[元块][零一二三四五六七八九角分]|\d+块[零一二三四五六七八九]{2,}|[.．]\d+\.\d|(?:^|[^\d])\.\d|[零一二三四五六七八九十百千万两]+[元块]/.test(body))
    return explicit ? {issue:'请一次记一笔，用数字写明实付金额，例如「记一笔 昨天午餐 32 元」。'} : null;
  const {cents,error}=calculate(values[0]);
  if (error) return explicit ? {issue:error} : null;
  const received=/到账|收到|收到了|入账|收入|^工资|^奖金/.test(body);
  const paid=/支出|支付|消费|花了|付了|给.*发.*红包/.test(body);
  if ((received && paid) || /收到.*(?:货|快递|包裹|礼物)|[未没]到账|没收到|到账[前后]/.test(body)) return unclear;
  const income=received;
  const kind=income?'income':'expense';
  const channel=/支付宝/.test(body)?'alipay':/微信/.test(body)?'wechat':/银行卡|信用卡|储蓄卡/.test(body)?'bank':/现金/.test(body)?'cash':'';
  const note=body.replace(/(?:微信|支付宝|银行卡|信用卡|储蓄卡|现金)(?:支付|付款|付)?/g,'')
    .replace(/[¥￥]?\s*\d+(?:\.\d+)?\s*(?:元钱?|块钱?|人民币)?/,'')
    .replace(/^(?:我|支出|消费|收入|花了|支付了?|付了|[,:\s])+/,'')
    .replace(/(?:花了|花费|支付了?|付了|用了|消费|支出|[,!。\s])+$/,'').trim();
  const path=category(income&&/利息/.test(body)?body:note,kind,catalog,date);
  if (explicit && /^(?:到账|支出|收入|付了|花了|花费|花|消费|钱)$/.test(note)) return {issue:'请写明这笔钱的用途。'};
  if (!explicit && (income || !note || !path || !/(?:花了|买了|支付了|付了|消费了|吃了|支出|实付)|^(?:早餐|早饭|午餐|午饭|晚餐|晚饭|咖啡|奶茶|打车|地铁|停车|买菜|外卖|加油)\s*[¥￥]?\d/.test(body))) return null;
  if (!note || note.length>50) return {issue:'请补充一笔简短的用途和金额，例如「记一笔 母亲节鲜花 268 元」。'};
  return {date,cents,kind,note,path,channel,privateOnly,explicit};
}
module.exports={category,annualMatcher,parse};
