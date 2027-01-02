const {cash}=require('../../lib/ledger-view');
const plan=require('../../lib/family-plan');
const family=require('../../lib/family');
const ui=require('../../lib/ui');
const store=require('../../lib/store');
const assetPie=require('../../lib/asset-pie');
const {offset}=require('../../lib/saving-goal');
const {tone}=require('../../lib/icons');
const {tones}=require('../../lib/accents');

function enumerateMonths(start,end){
  if(!start||!end||start>end)return [];
  const list=[];
  let cur=start;
  while(cur<=end&&list.length<60){
    list.push(cur);
    cur=offset(cur,1);
  }
  return list;
}
function resolveMonths(book,month,periodKey,rangeStart,rangeEnd,todayMonth){
  if(periodKey==='last')return [offset(todayMonth,-1)];
  if(periodKey==='three')return enumerateMonths(offset(todayMonth,-2),todayMonth);
  if(periodKey==='six')return enumerateMonths(offset(todayMonth,-5),todayMonth);
  if(periodKey==='year')return enumerateMonths(todayMonth.slice(0,4)+'-01',todayMonth);
  if(periodKey==='all'){
    const ms=[...new Set((book.items||[]).map(r=>r.month).filter(Boolean))].sort();
    return ms.length?ms:[todayMonth];
  }
  if(periodKey==='custom'&&rangeStart&&rangeEnd&&rangeStart<=rangeEnd){
    return enumerateMonths(rangeStart,rangeEnd);
  }
  return [month];
}
function formatPeriodLabel(periodKey,months){
  const fmt=m=>m.slice(0,4)+' 年 '+Number(m.slice(5))+' 月';
  if(periodKey==='all')return months.length>1?'全部（'+months[0]+' ~ '+months[months.length-1]+'）':'全部时间';
  if(months.length===1)return fmt(months[0]);
  if(periodKey==='three')return '近 3 个月';
  if(periodKey==='six')return '近 6 个月';
  if(periodKey==='year')return months[0].slice(0,4)+' 年至今';
  return months[0]+' ~ '+months[months.length-1];
}
const fmtPct = (part, whole) => {
  if (!(whole > 0) || !(part > 0)) return '';
  const p = part * 100 / whole;
  return p < 0.1 ? '<0.1%' : Number(p.toFixed(1)) + '%';
};
function buildFlowBreakdown(expenses, records, flowKind, who) {
  const isIncome = flowKind === 'income';
  const map = new Map();
  const byCat = new Map();
  let total = 0;
  if (isIncome) {
    for (const r of records || []) {
      if (r.kind !== 'receipt') continue;
      if (who !== 'all' && r.owner !== who) continue;
      const cat = family.groupOf(r);
      map.set(cat, (map.get(cat) || 0) + r.cents);
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat).push(r);
      total += r.cents;
    }
  } else {
    for (const r of expenses || []) {
      if (!r.payment) continue;
      if (who !== 'all' && r.payment.payer !== who) continue;
      const cat = family.groupOf(r);
      map.set(cat, (map.get(cat) || 0) + r.amount);
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat).push(r);
      total += r.amount;
    }
  }
  const positive = [...map.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const posTotal = positive.reduce((n, [, v]) => n + v, 0);
  const iconKind = isIncome ? 'income' : 'expense';
  const rawItems = positive.map(([name, cents]) => ({ name, cents, tone: tone(name, iconKind) }));
  const pie = assetPie.buildSlices(rawItems);
  const max = positive[0]?.[1] || 1;
  const art = require('../../lib/icons');
  const catalog = store.notebook()?.catalog;
  const rows = positive.map(([name, cents]) => {
    const color = (tones[tone(name, iconKind)] || tones.slate).mark;
    const count = (byCat.get(name) || []).length;
    return {
      name, cents, value: cash(cents), color, count,
      icon: art.picture(name, iconKind, catalog),
      share: fmtPct(cents, posTotal) || '0%',
      width: Math.max(4, Math.round(cents * 100 / max)),
    };
  });
  return { total: cash(total), totalCents: total, pie: pie.slices.length ? pie : null, rows, byCat };
}
function summary(book,m,annual){
  const months=annual?Array.from({length:12},(_,i)=>m.slice(0,5)+String(i+1).padStart(2,'0')):[m];
  const values=new Map(),total=[0,0,0],income=[0,0,0];
  const sides=[book.self,family.other(book.self)];
  for(const key of months){
    const stats=family.report(book,key);
    sides.forEach((s,i)=>{income[i]+=stats.receipts[s];income[2]+=stats.receipts[s]});
    for(const r of stats.expenses){
      if(!r.payment)continue;
      const label=family.groupOf(r);
      const sums=values.get(label)||[0,0,0],j=sides.indexOf(r.payment.payer);
      sums[j]+=r.amount;sums[2]+=r.amount;total[j]+=r.amount;total[2]+=r.amount;
      values.set(label,sums);
    }
  }
  return [{name:'到账',nums:income.map(cash)}, {name:'支出',nums:total.map(cash)},
    {name:'结余',nums:income.map((n,i)=>cash(n-total[i]))},
    ...[...values].sort((a,b)=>b[1][2]-a[1][2]).map(([name,sums])=>({name,nums:sums.map(cash)}))];
}
module.exports={
  resolveMonths,
  formatPeriodLabel,
  insights(book,stats,rangeExpenses,rangeRecords,isMultiMonth){
    const m=this.data.month;
    const {pending,decisions}=plan.matches(book,m);
    const view=x=>({...x,key:x.ref+'|'+x.other,value:cash(x.cents)});
    this.dupes=pending.concat(decisions);
    this.funds=null;
    const names=plan.labels(book);
    const side=book.self,partner=family.other(side);
    const who=['all',side,partner].includes(this.data.spendWho)?this.data.spendWho:'all';
    const flowKind=this.data.flowKind==='income'?'income':'expense';
    const expList=rangeExpenses||stats.expenses;
    const recList=rangeRecords||stats.records;
    const flowView=buildFlowBreakdown(expList,recList,flowKind,who);
    const whoExpenseCents=(expList||[]).reduce((n,r)=>!r.payment||(who!=='all'&&r.payment.payer!==who)?n:n+r.amount,0);
    const whoIncomeCents=(recList||[]).reduce((n,r)=>r.kind!=='receipt'||(who!=='all'&&r.owner!==who)?n:n+r.cents,0);
    this.spendPieSlices=flowView.pie?.slices||[];
    this.flowCatItems=flowView.byCat;
    this.flowCatRows=flowView.rows;
    this.flowMeta={flowKind,who,names,isMultiMonth:!!isMultiMonth};
    const spendVersion=this.spendPieVersion=(this.spendPieVersion||0)+1;
    const kindWord=flowKind==='income'?'收入':'支出';
    const spendTitle=who==='all'?'合计'+kindWord:names[who]+kindWord;
    this.spendPieTitle=spendTitle;
    const live = book.coop?.live || {};
    const tierOf = a => {
      if (a.tier && ['daily', 'savings', 'provident'].includes(a.tier)) return a.tier;
      if (a.group === 'provident' || (!a.credit && /公积金/.test(a.name))) return 'provident';
      if (a.credit || /微信|支付宝|银行|招行|工行|建行|农行|中行|交行|现金|储蓄卡|工资卡|花呗|信用卡/.test(a.name)) return 'daily';
      return 'savings';
    };
    const buckets = { savings: [], provident: [], daily: [] };
    const allDebts = [], memberLegacy = [];
    for (const k of [side, partner]) {
      const entry = live[k];
      if (!entry) continue;
      const isSelf = k === side;
      const personal = [];
      for (const a of entry.list || []) {
        const tier = tierOf(a);
        const item = { name: a.name, cents: a.balance, balance: cash(a.balance), day: entry.day,
          owner: names[k], side: isSelf ? 'self' : 'partner', credit: !!a.credit,
          order: isSelf ? 0 : 1 };
        buckets[tier].push(item);
        personal.push(item);
      }
      if (personal.length) {
        memberLegacy.push({ side: k, owner: names[k], day: entry.day,
          total: cash(personal.reduce((n, x) => n + x.cents, 0)), rows: personal });
      }
      for (const d of entry.debts || []) {
        allDebts.push({ ...d, day: entry.day, owner: names[k], side: isSelf ? 'self' : 'partner', order: isSelf ? 0 : 1 });
      }
    }
    const assemble = tier => buckets[tier].slice().sort((a, b) => a.order - b.order || b.cents - a.cents);
    const savingsRows = assemble('savings');
    const providentRows = assemble('provident');
    const dailyRows = assemble('daily');
    let lentCents = 0, owedCents = 0, debtNet = 0;
    const debtRows = allDebts
      .sort((a, b) => a.order - b.order || b.balance - a.balance)
      .map(d => {
        const signed = d.kind === 'lent' ? d.balance : -d.balance;
        if (d.kind === 'lent') lentCents += d.balance;
        else owedCents += d.balance;
        debtNet += signed;
        return { name: d.name, kind: d.kind, owner: d.owner, side: d.side,
          badge: (d.kind === 'lent' ? '借出' : '借入') + ' · ' + d.owner,
          tag: (d.kind === 'lent' ? '借出' : '借入') + ' · ' + d.owner,
          owed: d.kind === 'owed', cents: signed,
          balance: (d.kind === 'owed' ? '−' : '') + cash(d.balance) };
      });
    const sum = arr => arr.reduce((n, x) => n + x.cents, 0);
    const savingsCents = sum(savingsRows), providentCents = sum(providentRows), dailyCents = sum(dailyRows);
    const liveTotal = savingsCents + providentCents + dailyCents + debtNet;
    const pieItems = [
      { name: '储蓄', cents: savingsRows.reduce((n, x) => n + Math.max(0, x.cents), 0), tone: 'blue' },
      { name: '公积金', cents: providentRows.reduce((n, x) => n + Math.max(0, x.cents), 0), tone: 'apricot' },
      { name: '日常流动', cents: dailyRows.reduce((n, x) => n + Math.max(0, x.cents), 0), tone: 'mint' },
      { name: '外债（借出）', cents: lentCents, tone: 'violet' },
    ];
    const posTotal = pieItems.reduce((n, x) => n + Math.max(0, x.cents), 0);
    const buildMembers = (rowsList, isDebt = false) => {
      const bySide = new Map();
      for (const r of rowsList) {
        const key = r.side + '|' + r.owner;
        if (!bySide.has(key)) bySide.set(key, { side: r.side, owner: r.owner, list: [] });
        bySide.get(key).list.push(r);
      }
      const groupPos = rowsList.reduce((n, x) => n + Math.max(0, x.cents), 0);
      return [...bySide.values()].map(mEntry => {
        const mCents = mEntry.list.reduce((n, x) => n + x.cents, 0);
        const mPos = mEntry.list.reduce((n, x) => n + Math.max(0, x.cents), 0);
        return {
          side: mEntry.side,
          owner: mEntry.owner,
          cents: mCents,
          total: cash(mCents),
          owed: mCents < 0,
          share: fmtPct(mPos, posTotal),
          groupShare: fmtPct(mPos, groupPos),
          items: mEntry.list.map(x => ({
            name: x.name,
            tag: isDebt ? (x.kind === 'lent' ? '借出' : '借入') : (x.credit ? '信用卡' : ''),
            balance: x.balance,
            cents: x.cents,
            owed: isDebt ? x.owed : x.cents < 0,
            share: fmtPct(Math.max(0, x.cents), mPos),
          })),
        };
      });
    };
    const groups = [
      { key: 'savings', title: '储蓄', color: tones.blue.mark, fill: tones.blue.fill, cents: savingsCents, total: cash(savingsCents),
        posCents: savingsRows.reduce((n, x) => n + Math.max(0, x.cents), 0),
        share: fmtPct(savingsRows.reduce((n, x) => n + Math.max(0, x.cents), 0), posTotal),
        members: buildMembers(savingsRows),
        rows: savingsRows.map(x => ({ name: x.name, badge: x.owner, side: x.side, balance: x.balance, owed: x.cents < 0 })) },
      { key: 'provident', title: '公积金', color: tones.apricot.mark, fill: tones.apricot.fill, cents: providentCents, total: cash(providentCents),
        posCents: providentRows.reduce((n, x) => n + Math.max(0, x.cents), 0),
        share: fmtPct(providentRows.reduce((n, x) => n + Math.max(0, x.cents), 0), posTotal),
        members: buildMembers(providentRows),
        rows: providentRows.map(x => ({ name: x.name, badge: x.owner, side: x.side, balance: x.balance, owed: x.cents < 0 })) },
      { key: 'daily', title: '日常流动', color: tones.mint.mark, fill: tones.mint.fill, cents: dailyCents, total: cash(dailyCents),
        posCents: dailyRows.reduce((n, x) => n + Math.max(0, x.cents), 0),
        share: fmtPct(dailyRows.reduce((n, x) => n + Math.max(0, x.cents), 0), posTotal),
        members: buildMembers(dailyRows),
        rows: dailyRows.map(x => ({ name: x.name, badge: x.owner + (x.credit ? ' · 信用卡' : ''), side: x.side, balance: x.balance, owed: x.cents < 0 })) },
      { key: 'debt', title: '外债', color: tones.violet.mark, fill: tones.violet.fill, cents: debtNet, total: cash(debtNet),
        posCents: lentCents,
        share: fmtPct(lentCents, posTotal),
        members: buildMembers(debtRows, true),
        rows: debtRows.map(x => ({ name: x.name, badge: x.badge, side: x.side, balance: x.balance, owed: x.owed })) },
    ].filter(g => g.rows.length > 0);
    const segments = posTotal > 0 ? groups.filter(g => g.posCents > 0).map(g => ({
      key: g.key, title: g.title, color: g.color, pct: Math.max(3, Math.round(g.posCents * 100 / posTotal)),
    })) : [];
    const hasLive = groups.length > 0;
    const negAccounts = [...savingsRows, ...providentRows, ...dailyRows]
      .reduce((n, x) => n - Math.min(0, x.cents), 0);
    const totalDebt = negAccounts + owedCents;
    const familyPie = assetPie.buildSlices(pieItems);
    const pieNote = familyPie.slices.length && totalDebt ? '按正资产 ' + familyPie.totalText + ' 计算占比，另含负债 ' + cash(totalDebt) : '';
    this.familyPieSlices = familyPie.slices;
    const pieVersion = this.familyPieVersion = (this.familyPieVersion || 0) + 1;
    return {
      data: {
        flowKind,spendWho:who,spendPie:flowView.pie,spendCategories:flowView.rows,spendTotal:flowView.total,
        whoExpense:cash(whoExpenseCents),whoIncome:cash(whoIncomeCents),whoNet:cash(whoIncomeCents-whoExpenseCents),
        categoryDetail:null,
        liveFunds: hasLive ? {
          total: cash(liveTotal),
          summary: groups.map(g => g.title + ' ' + g.total).join(' · '),
          groups, segments,
          providentTotal: cash(providentCents), providentRows,
          members: memberLegacy,
          debtTotal: cash(debtNet), debtRows,
          pie: familyPie.slices.length ? familyPie : null, pieNote,
        } : null,
        role:book.coop?.roles?.[side]||'',selfName:names[side],partnerName:names[partner],
        canPublish:m<=require('../../lib/engine').CashPlan.today().slice(0,7),
        ownFunds:!!book.coop?.funds?.[m]?.[side],
        ownAssets:!!book.coop?.assets?.[side],
        dupes:pending.map(view),resolved:decisions.map(view),
      },
      afterPaint: () => {
        if(this.data.viewTab==='assets'&&this.data.showLiveFunds&&familyPie.slices.length)this.paintFamilyPie(pieVersion);
        if(this.data.viewTab==='report'&&this.spendPieSlices?.length)this.paintSpendPie(spendVersion);
      },
    };
  },
  updateFlowBreakdown(flowKind,who){
    if(!this.book)return;
    const names=this.flowMeta?.names||plan.labels(this.book);
    const isMultiMonth=!!this.flowMeta?.isMultiMonth;
    const expList=this.aggExpenses||[];
    const recList=this.aggRecords||[];
    const flowView=buildFlowBreakdown(expList,recList,flowKind,who);
    const whoExpenseCents=expList.reduce((n,r)=>!r.payment||(who!=='all'&&r.payment.payer!==who)?n:n+r.amount,0);
    const whoIncomeCents=recList.reduce((n,r)=>r.kind!=='receipt'||(who!=='all'&&r.owner!==who)?n:n+r.cents,0);
    this.spendPieSlices=flowView.pie?.slices||[];
    this.flowCatItems=flowView.byCat;
    this.flowCatRows=flowView.rows;
    this.flowMeta={flowKind,who,names,isMultiMonth};
    const spendVersion=this.spendPieVersion=(this.spendPieVersion||0)+1;
    const kindWord=flowKind==='income'?'收入':'支出';
    this.spendPieTitle=who==='all'?'合计'+kindWord:names[who]+kindWord;
    this.setData({
      flowKind,spendWho:who,spendPie:flowView.pie,spendCategories:flowView.rows,spendTotal:flowView.total,
      whoExpense:cash(whoExpenseCents),whoIncome:cash(whoIncomeCents),whoNet:cash(whoIncomeCents-whoExpenseCents),
      categoryDetail:null,
    },()=>{
      if(this.data.viewTab==='report'&&this.spendPieSlices?.length)this.paintSpendPie(spendVersion);
    });
  },
  paintSpendPie(version){
    const slices=this.spendPieSlices;
    if(!wx.createSelectorQuery||!slices?.length||version!==this.spendPieVersion)return;
    wx.createSelectorQuery().in(this).select('#familySpendPie').fields({node:true,size:true},box=>{
      if(!box?.node||!box.width||version!==this.spendPieVersion)return;
      assetPie.draw(box.node,box.width,wx.getWindowInfo?.().pixelRatio||2,slices,this.spendPieTitle||'分类占比',slices.length+' 类');
    }).exec();
  },
  pickFlowKind(e){
    const flowKind=e.currentTarget.dataset.kind;
    if(!flowKind||flowKind===this.data.flowKind||!this.book)return;
    this.updateFlowBreakdown(flowKind,this.data.spendWho||'all');
  },
  pickSpendWho(e){
    const who=e.currentTarget.dataset.who;
    if(!who||who===this.data.spendWho||!this.book)return;
    this.updateFlowBreakdown(this.data.flowKind||'expense',who);
  },
  openCategoryDetail(e){
    const name=e.currentTarget.dataset.name;
    if(!name||!this.flowCatItems)return;
    const list=this.flowCatItems.get(name)||[];
    if(!list.length)return;
    const {flowKind,who,names,isMultiMonth}=this.flowMeta||{flowKind:'expense',who:'all',names:{a:'我',b:'另一半'},isMultiMonth:false};
    const isIncome=flowKind==='income';
    const art=require('../../lib/icons');
    const catalog=store.notebook()?.catalog;
    const rowMeta=(this.flowCatRows||[]).find(r=>r.name===name);
    const subMap=new Map();
    let sum=0;
    const items=list.slice().reverse().map(r=>{
      const fullCat=family.displayCategory(r);
      const sub=fullCat.includes(' / ')?fullCat.split(' / ')[1]:'';
      const amt=isIncome?r.cents:r.amount;
      sum+=amt;
      if(sub){
        const cur=subMap.get(sub)||{name:sub,cents:0,count:0};
        cur.cents+=amt;cur.count+=1;
        subMap.set(sub,cur);
      }
      const actor=isIncome?names[r.owner]:names[r.payment?.payer||r.payer];
      const skipNames=new Set([fullCat,name,'共同开销','日常开销','实际收入','到手收入']);
      const memo=r.name&&!skipNames.has(r.name)?r.name:'';
      const tag=isIncome?'收入':r.kind==='refund'?'退款':'支出';
      const monthTag=isMultiMonth&&r._month?r._month:'';
      const credit=isIncome||r.kind==='refund';
      return {
        id:r.id,
        title:fullCat,
        icon:art.picture(fullCat,isIncome?'income':'expense',catalog),
        note:[memo,monthTag,actor+' · '+tag].filter(Boolean).join(' · '),
        value:(credit?'+':'−')+cash(Math.abs(amt)),
        credit,
      };
    });
    const subs=[...subMap.values()].sort((a,b)=>b.cents-a.cents)
      .map(s=>({name:s.name,value:cash(s.cents),count:s.count}));
    this.setData({
      categoryDetail:{
        name,
        color:rowMeta?.color||(tones[tone(name,isIncome?'income':'expense')]||tones.slate).mark,
        kindLabel:isIncome?'收入':'支出',
        whoLabel:who==='all'?'合计':names[who],
        total:cash(sum),
        count:items.length,
        subs,
        items,
      },
    });
    this.syncBackGuard?.();
  },
  closeCategoryDetail(){
    this.setData({categoryDetail:null});
    this.syncBackGuard?.();
  },
  inspectFromDetail(e){
    const id=e.currentTarget.dataset.id;
    this.setData({categoryDetail:null});
    if(id)this.inspect({currentTarget:{dataset:{id}}});
  },
  tapFlowPie(e){
    const point=e.changedTouches?.[0];
    const slices=this.spendPieSlices;
    if(!slices?.length||!wx.createSelectorQuery)return;
    wx.createSelectorQuery().in(this).select('#familySpendPie').boundingClientRect(rect=>{
      if(!rect?.width)return;
      const left=point?.clientX!=null?point.clientX-rect.left:point?.x??(e.detail.x-rect.left);
      const top=point?.clientY!=null?point.clientY-rect.top:point?.y??(e.detail.y-rect.top);
      const x=left*2/rect.width-1;
      const y=top*2/rect.height-1;
      const r=Math.hypot(x,y);
      if(r>1||r<0.5)return;
      const turn=(Math.atan2(x,-y)/(Math.PI*2)+1)%1;
      const hit=slices.find(s=>turn>=s.start&&turn<s.end);
      if(hit&&this.flowCatItems?.has(hit.name))this.openCategoryDetail({currentTarget:{dataset:{name:hit.name}}});
    }).exec();
  },
  paintFamilyPie(version){
    const slices=this.familyPieSlices;
    if(!wx.createSelectorQuery||!slices?.length||version!==this.familyPieVersion)return;
    wx.createSelectorQuery().in(this).select('#familyAssetPie').fields({node:true,size:true},box=>{
      if(!box?.node||!box.width||version!==this.familyPieVersion)return;
      assetPie.draw(box.node,box.width,wx.getWindowInfo?.().pixelRatio||2,slices,'家庭资产',slices.length+' 项');
    }).exec();
  },
  toggleLiveFunds(){
    const open=!this.data.showLiveFunds;
    const version=this.familyPieVersion=(this.familyPieVersion||0)+1;
    this.setData({showLiveFunds:open},()=>{
      if(open&&this.familyPieSlices?.length)this.paintFamilyPie(version);
    });
  },
  toggleAssetGroup(e){
    const key=e.currentTarget.dataset.key;
    if(!key)return;
    const next={...(this.data.collapsedAssetGroups||{}),[key]:!this.data.collapsedAssetGroups?.[key]};
    const allOpen=this.computeAllAssetsExpanded(next,this.data.expandedAssetMembers||{});
    this.setData({collapsedAssetGroups:next,allAssetsExpanded:allOpen});
  },
  toggleAssetMember(e){
    const key=e.currentTarget.dataset.key;
    if(!key)return;
    const next={...(this.data.expandedAssetMembers||{}),[key]:!this.data.expandedAssetMembers?.[key]};
    const allOpen=this.computeAllAssetsExpanded(this.data.collapsedAssetGroups||{},next);
    this.setData({expandedAssetMembers:next,allAssetsExpanded:allOpen});
  },
  computeAllAssetsExpanded(collapsedGroups,expandedMembers){
    const groups=this.data.liveFunds?.groups||[];
    if(!groups.length)return false;
    for(const g of groups){
      if(collapsedGroups[g.key])return false;
      for(const m of g.members||[]){
        if(!expandedMembers[g.key+':'+m.side])return false;
      }
    }
    return true;
  },
  toggleAllAssets(){
    const groups=this.data.liveFunds?.groups||[];
    if(!groups.length)return;
    if(this.data.allAssetsExpanded){
      this.setData({collapsedAssetGroups:{},expandedAssetMembers:{},allAssetsExpanded:false});
      return;
    }
    const expanded={};
    for(const g of groups){
      for(const m of g.members||[])expanded[g.key+':'+m.side]=true;
    }
    this.setData({collapsedAssetGroups:{},expandedAssetMembers:expanded,allAssetsExpanded:true});
  },
  openAssets(){require('../../lib/nav').goOrBack('/statements/assets?month='+this.data.month)},
  editRole(){
    this.setData({editingRole:!this.data.editingRole,roleDraft:this.data.role});
  },
  roleInput(e){this.setData({roleDraft:e.detail.value})},
  setRole(e){
    const role=e.currentTarget.dataset.role??this.data.roleDraft;
    if(!this.book?.id||this.book.archived)return;
    return this.run(async()=>{
      await this.commit({type:'coop',op:'role',role});
      this.setData({editingRole:false});
    });
  },
  shareFunds(e){
    const book=this.book,month=this.data.month;
    if(!book?.id||book.archived||!store.status().connected||this.scope!==store.agentScope())return;
    return this.run(async()=>{
      const cancel=!!e.currentTarget.dataset.cancel;
      if(!cancel)await store.waitForBills();
      const token=store.importToken();
      const change={type:'coop',op:'funds',month,channels:null};
      let message='撤回你在 '+month+' 分享的渠道汇总，不影响个人账本。';
      if(!cancel){
        const report=require('../../lib/finance-tools').snapshot(store.notebook().tools,store.checkedLedger().rows,month);
        if(!report.list.length)return wx.navigateTo({url:'/statements/assets?month='+month});
        change.day=report.day;
        change.channels=report.list.map(({name,balance,income,expense,refund,incoming,outgoing})=>
          ({name,balance,income,expense,refund,incoming,outgoing}));
        message='对方将看到截至 '+report.day+' 的全部渠道名称、余额、收支、退款和周转汇总，包括仅个人可见的收支金额，不含流水明细。后续变化需手动更新。'+
          (report.unassigned?'还有 '+report.unassigned+' 笔未纳入余额。':'')+'\n'+
          report.list.map(x=>x.name+' '+cash(x.balance)).join('，');
      }
      if(!await ui.confirm(cancel?'撤回资金月报？':'分享 '+month+' 资金月报？',message,cancel?'撤回':'分享'))return;
      if(book!==this.book||month!==this.data.month||token!==store.importToken())throw Error('账本已更新，请重新核对。');
      await this.commit(change);
    });
  },
  shareBalance(e){
    const book=this.book;
    if(!book?.id||book.archived||!store.status().connected)return;
    return this.run(async()=>{
      await store.waitForBills();
      const data=store.notebook().tools;
      const cancel=!!e.currentTarget.dataset.cancel;
      if(!cancel&&!Object.keys(data?.accounts||{}).length)return wx.navigateTo({url:'/statements/assets'});
      const today=require('../../lib/engine').CashPlan.today();
      const {total,unassigned}=require('../../lib/finance-tools').balances(data,store.checkedLedger().rows,today);
      const stamp=store.importToken();
      if(!await ui.confirm(cancel?'停止展示净资产？':'分享今日净资产？',cancel?'将撤回你上次分享的金额。':
        '仅分享合计 '+cash(total)+' 和日期，不含账户名和明细。共同账户请只登记一次。'+
        (unassigned?'有 '+unassigned+' 笔未指定账户，请先核对。':'')+'之后余额变化需主动更新。',cancel?'撤回':'分享合计'))return;
      if(book!==this.book||stamp!==store.importToken())throw Error('账本已更新，请重新核对。');
      await this.commit({type:'coop',op:'assets',cents:cancel?null:total});
    });
  },
  toggleSummary(e){
    this.setData(e.currentTarget.dataset.year?{summaryAnnual:!this.data.summaryAnnual}:{showSummary:!this.data.showSummary});
    this.paint(this.book);
  },
  toggleFunds(){this.setData({showFunds:!this.data.showFunds})},
  settleDuplicate(e){
    const {ref,other,mode}=e.currentTarget.dataset;
    const row=this.dupes.find(x=>x.ref===ref&&x.other===other);
    if(!row||this.data.archive)return;
    if(row.ambiguous&&mode==='merge')return ui.toast('多笔同额，请从个人记录取消多余共享');
    const current=this.book;
    return this.run(async()=>{
      if(mode==='merge'&&!await ui.confirm('两个人记了同一笔？',row.name+' '+cash(row.cents)+'，仅在家庭统计中排除我记的这笔。两人的个人记录均保留。','确认合并'))return;
      if(current!==this.book)return;
      await this.commit({type:'coop',op:'duplicate',ref,other:row.other,mode});
    });
  },
  chooseReserve(){
    const state=store.status();
    if(this.data.archive||this.data.busy)return;
    const annual=(state.profile?.settings.annualExpenses||[]).map(x=>({name:x.name,cents:Math.round(x.amount*100),
      interval:x.intervalMonths||12,anchor:require('../../lib/engine').CashSchedule.annualNext(x,this.data.month+'-01',true)}));
    this.options=[...require('../../lib/fixed').list(state),...annual].filter(r=>r.interval>1&&r.anchor);
    if(!this.options.length)return wx.navigateTo({url:'/pages/fixed/index'});
    this.setData({fundOptions:this.options.map(r=>r.name+' · 每 '+r.interval+' 个月 '+cash(r.cents))});
  },
  closeFunds(){this.setData({fundOptions:null,payOptions:null})},
  adopt(e){
    const r=this.options[Number(e.currentTarget.dataset.i)];
    const from=this.data.month,book=this.book;
    if(!r)return;
    wx.showActionSheet({itemList:['夫妻共同承担','由我支付'],success:({tapIndex})=>this.run(async()=>{
      if(!await ui.confirm('加入家庭预留？','从 '+from+' 开始，双方能看到「'+r.name+'」的金额和周期。不要再把同一份预算放入共同钱罐。','共享预留'))return;
      if(book!==this.book||from!==this.data.month)return;
      await this.commit({type:'coop',op:'reserve',ref:ui.id(),name:r.name,cents:r.cents,interval:r.interval,
        from,due:r.anchor.slice(0,7),payer:tapIndex===0?'joint':book.self});
      this.closeFunds();
    })});
  },
  stopReserve(e){
    const ref=e.currentTarget.dataset.key,from=this.data.month;
    return this.run(async()=>{
      if(await ui.confirm('从本月停止预留？','已记付款和此前月份保留。','停用'))
        await this.commit({type:'coop',op:'stop',ref,from});
    });
  },
  setPayment(e){
    const lines=this.funds||plan.budget(this.book,this.data.month,family.report(this.book,this.data.month)).lines;
    const fund=lines.find(x=>x.key===e.currentTarget.dataset.key);
    if(!fund)return;
    const paid=family.report(this.book,this.data.month).expenses.filter(r=>r.kind==='expense'&&
      (fund.payer==='joint'||fund.payer===r.payer));
    this.setData({fundKey:fund.key,payOptions:[{id:'',text:'本月尚未付款'},...paid.map(r=>({id:r.id,
      text:plan.labels(this.book)[r.payer]+' · '+r.name+' '+cash(r.cents)+(r.id===fund.payment?' ✓':'')}))]});
  },
  applyPayment(e){
    const {fundKey,month}=this.data;
    return this.run(async()=>{
      await this.commit({type:'coop',op:'payment',ref:fundKey,month,payment:e.currentTarget.dataset.id});
      this.closeFunds();
    });
  }
};
