import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import cloud from '../cloudfunctions/wealth/service.js';
import personal from '../miniprogram/lib/personal.js';
import plan from '../miniprogram/lib/plan.js';
import engine from '../miniprogram/lib/engine.js';
import dialog from '../miniprogram/lib/dialog-plan.js';
import { vault } from '../cloudfunctions/wealth/vault.js';
const require = createRequire(import.meta.url);
const partial = {
  facts:{pay:12000,period:'month',basis:'net',spend:5600,cash:998877},
  items:[
    {kind:'rent',id:'rent',name:'房租',amount:3000,months:3},
    {kind:'expense',id:'custom',name:'测试专有姓名',amount:900,months:1},
    {kind:'living_fixed',id:'utilities',name:'水电燃气',amount:200},
    {kind:'goal',id:'g1',name:'测试目标',amount:50000}
  ], messages:['不要保存'],
};
function fixture(t) {
  const env = { LEDGER_ENCRYPTION_KEY:randomBytes(32).toString('hex'), DEEPSEEK_API_KEY:'stub', ALLOW_PAID_AI:'yes' };
  const docs = new Map(), cache = new Map(), payloads = [], original = global.fetch;
  const db = {
    production:true,
    get:async id=>structuredClone(docs.get(id)),
    put:async(id,row)=>docs.set(id,structuredClone(row)),
    range:async()=>[],
    transaction:async fn=>fn(db)
  };
  const api = (who,actor,action) => cloud.service(db,cloud.APPID,who,env,actor,action);
  const choice = { user:'one', confirm:true, reply:{intent:'ask',changes:[],reply:'我来帮你算。'} };
  global.fetch=async (url,opt)=>{
    if (!opt.body) return {ok:true,json:async()=>({data:[{id:'deepseek-flash'}]})};
    payloads.push(JSON.parse(opt.body));
    if (choice.offline) throw Error('off');
    const call={function:{name:'plan_turn',arguments:JSON.stringify(choice.reply)}};
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{tool_calls:[call]}}]})};
  };
  global.wx={getStorageSync:key=>structuredClone(cache.get(key)),setStorageSync:(key,value)=>cache.set(key,structuredClone(value)),
    removeStorageSync:key=>cache.delete(key), getStorageInfoSync:()=>({keys:[...cache.keys()]}),
    hideKeyboard(){},showToast(){},showModal(opts){opts.success?.({confirm:choice.confirm,cancel:!choice.confirm});opts.complete?.({});},
    cloud:{callFunction:async({data})=>({result:{ok:true,data:await api(choice.user,data.actor,data.action)[data.action](data)}})}};
  const paths=['lib/store','lib/agent-client','pages/assistant/index','pages/account/index'].map(n=>require.resolve('../miniprogram/'+n));
  const reset=()=>{for(const path of paths)delete require.cache[path];};
  reset();
  function page(i) {
    let definition;
    global.Page=value=>{definition=value;};
    delete require.cache[paths[i]];
    require(paths[i]);
    const view={...definition,data:structuredClone(definition.data),setData(data,fn){Object.assign(this.data,data);fn?.();}};
    view.onLoad();
    view.onShow();
    return view;
  }
  const context = () => JSON.parse(payloads.at(-1).messages[1].content.split('\n')[1]);
  t.after(()=>{reset();global.fetch=original;delete global.wx;delete global.Page;});
  return {api,db,docs,env,choice,context,payloads,cache,reset,store:()=>require(paths[0]),home:()=>page(2),account:()=>page(3)};
}
test('only selected structured facts survive a partial plan or backup and fixed costs count once',()=>{
  const saved = personal.starterFrom(partial);
  assert.equal(saved.facts.cash,undefined);
  assert.equal(saved.messages,undefined);
  assert.equal(saved.items.length,3);
  const restored=plan.backup({version:1,starter:saved,records:[],settings:null,bills:{entries:[],files:[]}});
  assert.deepEqual(restored.starter,saved);
  const s=personal.summarize(null,saved,'2027-01');
  assert.equal(s.income,12000);
  assert.equal(s.fixedMonthly,4100);
  assert.equal(s.balance,6400);
  assert.equal(s.timingMissing,true);
  assert.equal(s.fixed.find(i=>i.category==='房租').payment,9000);
  assert.doesNotMatch(JSON.stringify(s),/专有姓名|测试目标|998877|custom|不要保存/);
  const draft=personal.withStarter(dialog.draftFrom(null),saved);
  const upgraded=dialog.applyTurn(draft,{intent:'update',changes:[
    {op:'fact',key:'cash',value:'30000'},{op:'upsert',kind:'rent',anchor:'2026-09-01'}
  ]});
  const full=dialog.materialize(upgraded.draft,null).profile;
  assert.equal(personal.summarize(full,null,'2027-01').fixedMonthly,4100);
});
test('income calculations respect tax basis, weekly pay cycles, periodic reserves and transfers',()=>{
  const facts={...plan.factsFrom(null),pay:16000,cash:50000,spend:7000,start:'2026-01-01',basis:'gross',
    recurring:[
      {id:'rent',type:'rent',amount:9000,interval:3,anchor:'2026-01-01'},
      {id:'other',type:'income',name:'副业',amount:500,interval:1},
      {id:'notincome',type:'transfer',name:'本人账户',amount:9999,interval:1},
      {id:'car',type:'expense',name:'车贷',amount:1000,interval:1}
    ], livingItems:{rent:3000,fixedOther:1300},annualExpenses:[{id:'annual',name:'年度',amount:1200,firstDue:'2027-01-01'}]};
  const profile=engine.CashAdvice.profileFromFacts(facts);
  const snapshot=personal.summarize(profile,null,'2026-06');
  assert.equal(snapshot.netWage,engine.PayrollTax.calculate(profile.tax,{year:2026,withBonus:false}).months[5].wageCash);
  assert.equal(snapshot.income,snapshot.netWage+500);
  assert.equal(snapshot.fixedMonthly,4300);
  assert.equal(snapshot.periodicReserve,100);
  assert.equal(snapshot.balance,Math.round((snapshot.income-7100)*100)/100);
  const week=personal.starterFrom({facts:{pay:1000,period:'week',basis:'net',payday:5},items:[]});
  assert.equal(personal.summarize(null,week,'2027-01').netWage,5000);
  assert.equal(personal.summarize(null,week,'2027-01').balance,null);
  week.facts.basis='gross';
  assert.equal(personal.summarize(null,week,'2027-01').netWage,null);
  assert.equal(personal.monthFor('下个月','2026-12-29'),'2027-01');
  assert.equal(personal.monthFor('这个月','2026-12-29'),'2026-12');
});
test('encrypted personal starter stays isolated, handles stale writes, and rejects malformed values',async t=>{
  const {api,docs,db,env}=fixture(t);
  const a=api('one'),b=api('two');
  const {scope}=await a.session();
  const result=await a.savePlan({profile:null,starter:partial,revision:0});
  assert.equal(docs.get(scope+'-plan').vault,1);
  assert.doesNotMatch(JSON.stringify([...docs]),/测试专有姓名/);
  assert.doesNotMatch(JSON.stringify(await vault(db,env).get(scope+'-plan')),/不要保存|998877/);
  assert.deepEqual((await a.getPlan()).starter,result.starter);
  assert.equal((await b.getPlan()).starter,undefined);
  await assert.rejects(a.savePlan({profile:null,revision:0,starter:{facts:{pay:9800},items:[]}}),{code:'CONFLICT'});
  await assert.rejects(a.savePlan({profile:null,revision:1,starter:{facts:{pay:-3},items:[]}}));
  assert.equal((await a.savePlan({profile:null,revision:1})).starter.facts.pay,12000);
  assert.equal((await a.savePlan({profile:null,revision:2,starter:null})).starter,undefined);
});
test('personalization is opt-in, scoped and independent from chat, server strips arbitrary fields',async t=>{
  const f=fixture(t),store=f.store();
  await store.saveProfile(null,0,partial);
  store.setAI('chat',true);
  const agent=require('../miniprogram/lib/agent-client');
  const ask=()=>agent.turn({message:'按我的收支规划下个月',scenario:'私人资料',plan:partial,personalized:true});
  await ask();
  assert.equal(f.context().plan,undefined);
  store.setAI('planning',true);
  await ask();
  assert.equal(f.context().plan.income,12000);
  assert.equal(f.context().history,undefined);
  assert.doesNotMatch(JSON.stringify(f.context()),/私人资料|测试专有姓名|998877/);
  store.setAI('memory',true);
  const {epoch}=store.aiPreferences();
  store.setAI('planning',false);
  assert.notEqual(store.aiPreferences().epoch,epoch);
  await ask();
  assert.equal(f.context().plan,undefined);
  await f.api('one').agentTurn({useAI:true,body:{message:'测试',personalized:true,plan:{
    month:'2027-01',memo:'PRIVATE',income:'PRIVATE',fixed:[{category:'PRIVATE',monthly:1,interval:1,payment:1}]}}});
  assert.doesNotMatch(JSON.stringify(f.context()),/PRIVATE/);
  store.setAI('planning',true);
  store.setAI('chat',false);
  store.setAI('chat',true);
  assert.equal(store.aiPreferences().planning,false);
});
test('end to end: consent, saved salary without balance, new chat, new device, undo, question, fallback and revocation',async t=>{
  const f=fixture(t);
  let store=f.store();
  await store.connect(true);
  store.setAI('chat',true);
  store.setAI('planning',true);
  let home=f.home();
  f.choice.reply={intent:'update',reply:'请核对金额',changes:[
    {op:'fact',key:'pay',value:'12000'},{op:'fact',key:'basis',value:'net'},
    {op:'fact',key:'spend',value:'5600'},{op:'upsert',kind:'rent',amount:3000,months:3}
  ]};
  f.choice.confirm=false;
  await home.submit('每月到手12000，每季房租9000，生活费5600');
  assert.equal(store.status().starter,null);
  assert.equal(store.agentState(),null);
  f.choice.confirm=true;
  await home.submit('每月到手12000，每季房租9000，生活费5600');
  assert.equal(home.data.error,'');
  assert.equal(home.data.messages.at(-1).card.value,'¥6,400');
  assert.equal(store.status().profile,null);
  assert.equal(store.status().starter.facts.pay,12000);
  assert.equal(store.status().revision,1);
  await home.clearChat();
  assert.equal(store.agentState(),null);
  assert.equal(store.status().starter.facts.pay,12000);
  // A fresh install has to reauthorize model access, even with the same ledger.
  f.cache.clear();f.reset();store=f.store();
  await store.connect(true);
  assert.equal(store.aiPreferences().planning,false);
  assert.equal(store.agentState(),null);
  store.setAI('chat',true);store.setAI('planning',true);
  home=f.home();
  f.choice.reply={intent:'update',reply:'收到',changes:[{op:'fact',key:'pay',value:'9000'}]};
  await home.submit('结合我的固定开支，帮我规划下个月的收支');
  assert.equal(f.context().plan.pay,12000);
  assert.equal(f.context().plan.fixedMonthly,3000);
  assert.equal(f.context().history,undefined);
  assert.equal(store.status().revision,1);
  await home.submit('工资改成9000');
  assert.equal(store.status().starter.facts.pay,9000);
  await home.undo();
  assert.equal(store.status().starter.facts.pay,12000);
  f.choice.offline=true;
  await home.submit('帮我规划下个月');
  assert.match(home.data.messages.at(-1).text,/6,400/);
  const account=f.account();
  await account.forgetStarter();
  assert.equal(store.status().starter,null);
  assert.equal(store.agentState(),null);
  assert.equal((await f.api('one').getPlan()).starter,undefined);
});
test('offline fallback reads named commitments, preserves net basis and avoids writing hypotheticals',async t=>{
  const f=fixture(t), store=f.store();
  store.setAI('chat',true);
  store.setAI('planning',true);
  f.choice.offline=true;
  const home=f.home();
  await home.submit('我每月到手12000，房租季付9000，每月车贷1100，生活费共6000');
  assert.equal(home.data.error,'');
  const summary=personal.summarize(null,store.status().starter);
  assert.equal(summary.fixedMonthly,4100);
  assert.equal(summary.balance,6000);
  await home.submit('工资改成13000');
  assert.equal(store.status().starter.facts.basis,'net');
  await home.submit('如果工资改成16000会怎样？');
  assert.equal(store.status().starter.facts.pay,13000);
  await home.submit('帮我规划下个月');
  assert.equal(home.data.messages.at(-1).card.value,'¥7,000');
});
test('old device drafts only become personal facts through explicit review',async t=>{
  const f=fixture(t), store=f.store(), home=f.home();
  // Simulate the original local-only choice before creating a legacy draft.
  f.choice.confirm=false;
  await home.submit('每月到手12000，房租3000');
  assert.equal(store.status().starter,null);
  store.setAI('chat',true);
  store.setAI('planning',true);
  const account=f.account();
  assert.equal(account.data.canSaveDraft,true);
  f.choice.confirm=false;
  await account.saveDraftFacts();
  assert.equal(store.status().starter,null);
  f.choice.confirm=true;
  await account.saveDraftFacts();
  assert.equal(store.status().starter.facts.pay,12000);
  assert.equal(f.payloads.length,0);
});
test('fresh ledger makes a text-free readiness check, then one consent enables all three and persists',async t=>{
  const f=fixture(t), store=f.store(), home=f.home();
  const calls=[], prompts=[], real=wx.cloud.callFunction;
  wx.cloud.callFunction=async args=>{calls.push(args.data);return real(args);};
  wx.showModal=opts=>{prompts.push(opts);};
  const sending=home.submit('第一条私密消息');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[{action:'aiStatus'}]);
  assert.equal(f.payloads.length,0);
  assert.equal(prompts.length,1);
  assert.equal(prompts[0].confirmText,'同意开启');
  assert.equal(store.aiPreferences().chat,false);
  prompts[0].success({confirm:true});
  await sending;
  const prefs=store.aiPreferences();
  assert.equal(prefs.chat && prefs.planning && prefs.memory,true);
  assert.equal(prefs.classify,false);
  assert.equal(home.data.planning && home.data.memory && home.data.deepseek,true);
  assert.ok(prefs.epoch);
  assert.equal(f.payloads.length,1);
  assert.equal(f.context().history,undefined);
  f.reset();
  const again=f.home();
  await again.submit('请继续');
  assert.equal(prompts.length,1);
  assert.equal(f.context().history[0].text,'第一条私密消息');
  assert.equal(f.store().aiPreferences().epoch,prefs.epoch);
  f.store().setAI('memory',false);
  await again.submit('不要把历史发出去');
  assert.equal(f.context().history,undefined);
  assert.equal(f.store().aiPreferences().memory,false);
  assert.equal(prompts.length,1);
});
test('local-only choice persists without uploads, separate account can enable the bundle',async t=>{
  const f=fixture(t),store=f.store(), home=f.home();
  let prompts=0;
  wx.showModal=opts=>{ prompts++;opts.success({cancel:true,confirm:false}); };
  await home.submit('只在这台手机处理');
  await home.submit('再问一次');
  assert.equal(prompts,1);
  assert.equal(f.payloads.length,0);
  assert.equal(store.needsAssistantChoice(),false);
  await store.connect(true);
  assert.equal(store.needsAssistantChoice(),true);
  wx.showModal=opts=>{ prompts++;opts.success({confirm:true}); };
  const cloudHome=f.home();
  await cloudHome.submit('新账本');
  assert.equal(prompts,2);
  assert.equal(store.aiPreferences().memory,true);
  assert.equal(f.context().history,undefined);
  store.device();
  assert.equal(store.aiPreferences().chat,false);
  assert.equal(store.needsAssistantChoice(),false);
});
test('settings bundle is explicit, keeps classification unchanged and never includes earlier history',async t=>{
  const f=fixture(t),store=f.store();
  await store.connect(true);
  store.setAI('chat',true);
  store.setAI('memory',true);
  store.setAI('classify',true);
  const home=f.home();
  await home.submit('之前的聊天');
  const old=store.aiPreferences();
  const account=f.account();
  await new Promise(resolve=>setImmediate(resolve));
  f.choice.confirm=false;
  await account.enableBundle();
  assert.deepEqual(store.aiPreferences(),old);
  f.choice.confirm=true;
  await account.enableBundle();
  assert.equal(account.data.ai.planning,true);
  assert.equal(account.data.ai.classify,true);
  assert.notEqual(store.aiPreferences().epoch,old.epoch);
  await home.submit('继续聊聊');
  assert.equal(f.context().history,undefined);
  store.setAI('chat',false);
  await home.submit('关闭了');
  assert.equal(f.payloads.length,2);
  assert.equal(store.aiPreferences().classify,true);
});
test('missing cloud configuration stays local, switching ledgers during a prompt cancels the send',async t=>{
  const f=fixture(t),store=f.store(), home=f.home();
  const call=wx.cloud.callFunction;
  wx.cloud.callFunction=async()=>({result:{ok:true,data:{state:'disabled'}}});
  let prompt;
  wx.showModal=opts=>{prompt=opts;};
  await home.submit('没有配置');
  assert.equal(prompt,undefined);
  assert.equal(f.payloads.length,0);
  assert.equal(store.needsAssistantChoice(),true);
  wx.cloud.callFunction=call;
  const sending=home.submit('这条不能发给别人');
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(prompt);
  await store.connect(true);
  prompt.success({confirm:true});
  await sending;
  assert.equal(f.payloads.length,0);
  assert.equal(store.aiPreferences().chat,false);
  assert.equal(store.agentState(),null);
  store.device();
  assert.equal(store.aiPreferences().chat,false);
});
