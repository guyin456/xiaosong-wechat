import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import cloud from '../cloudfunctions/wealth/service.js';
import { vault } from '../cloudfunctions/wealth/vault.js';
import family from '../miniprogram/lib/family.js';
import disk from '../miniprogram/lib/family-storage.js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const environment = () => ({ LEDGER_ENCRYPTION_KEY: randomBytes(32).toString('hex') });
function fixture(beforeCommit = () => {}) {
  const env = environment(), docs = new Map(), writes = [];
  const db = {
    production: true,
    async get(id) { return structuredClone(docs.get(id)); },
    async put(id, value) { docs.set(id, structuredClone(value)); },
    async range(prefix, cursor, count) {
      return [...docs.keys()].sort().filter(k=>k.startsWith(prefix) && k>prefix+cursor).slice(0,count)
        .map(k=>({_id:k,...structuredClone(docs.get(k))}));
    },
    async transaction(fn) {
      const changes = new Map();
      // CloudBase allows parallel transactions, but using the same one twice
      // before its previous request settles yields "Transaction is busy".
      let busy = false;
      const single = async action => {
        assert.equal(busy, false, 'Transaction is busy');
        busy = true;
        try { return await action(); }
        finally { busy = false; }
      };
      const value = await fn({
        get: key => single(() => { assert.equal(changes.size, 0, 'read after write'); return db.get(key); }),
        put: (key, doc) => single(() => changes.set(key, structuredClone(doc))),
        remove: key => single(() => changes.set(key, null)),
      });
      await beforeCommit(changes);
      for (const [key,row] of changes) {
        writes.push(key);
        if (row) docs.set(key,row);
        else docs.delete(key);
      }
      return value;
    },
  };
  const api = (who, actor = '') => cloud.service(db, cloud.APPID, who, env, actor);
  return { db, docs, writes, env, api };
}
test('a failed import group can be retried without losing corrections or duplicating saved bills', async () => {
  let commits = 0, waiting = 0, peak = 0;
  const { db, docs, env, api } = fixture(async changes => {
    if (![...changes.keys()].some(id => id.includes('-b-'))) return;
    if (++commits === 2) throw new Error('interrupted');
    peak = Math.max(peak, ++waiting);
    await new Promise(resolve => setImmediate(resolve));
    waiting--;
  });
  const { uid } = await api('owner').session();
  const importer = actor => cloud.service(db, cloud.APPID, 'owner', env, actor, 'importBills');
  const entries = Array.from({length:60}, (_,i) => ({
    key:'other:xq1:cash:test'+i, date:'2026-12-03', source:'other', kind:'expense',
    cents:100+i, merchant:'测试店', category:'餐饮',
  }));
  await assert.rejects(importer('stale').importBills({entries}), {code:'AUTH'});
  assert.equal(commits,0);
  const ledger = importer(uid);
  await assert.rejects(ledger.importBills({entries}), /interrupted/);
  assert.equal(waiting,0);
  assert.ok(peak > 1 && peak <= 6);
  const partial = (await ledger.listBills({})).entries;
  assert.ok(partial.length > 0 && partial.length < 60);
  const key = partial[0].key;
  await ledger.correct({key,field:'chosenCategory',value:'交通出行'});
  const result = await ledger.importBills({entries});
  assert.equal(result.duplicates,partial.length);
  assert.equal(result.added,60-partial.length);
  assert.deepEqual(result.entries.map(row => row.key), entries.map(row => row.key));
  assert.equal(result.entries.find(row => row.key === key).chosenCategory,'交通出行');
  assert.equal((await ledger.importBills({entries})).added,0);
  assert.equal((await ledger.listBills({})).entries.length,60);
  assert.ok([...docs].filter(([id])=>id.includes('-b-')).every(([,row])=>row.vault===1));
  assert.equal((await api('other').listBills({})).entries.length,0);
});

const entry = n => ({ type:'add', kind:'expense', name:'周末采购', id:'entry_' + n,
  source:'origin_' + n, owner:'joint', month:'2026-12', payer:'a', cents:100+n });
const ref = ({ id, revision }) => ({ id, revision });
const send = api => (action,data) => api[action](data);
test('2,501 records, page boundary deduplication, sparse deletion, delta read and role checks', async () => {
  const { api, docs, writes } = fixture();
  const a = api('first'), stranger = api('x');
  const initial = { items:Array.from({length:2501},(_,i)=>entry(i)) };
  let book = await disk.receive(send(a),'familyCreate',{initial});
  assert.equal(book.items.length,2501);
  assert.equal(book.blocks.length,14);
  const calls=[];
  const fetch=(action,args)=>{calls.push(action);return send(a)(action,args);};
  const same=await disk.receive(fetch,'familyGet',{},book);
  assert.equal(same.items,book.items);
  assert.deepEqual(calls,['familyGet']);
  assert.equal(await disk.receive(send(stranger),'familyGet',{},book),null);
  assert.equal(book.items.at(-1).cents,2600);
  assert.ok([...docs].filter(([k])=>/^h[fpmax]-/.test(k)).every(([,v])=>v.vault===1));
  assert.ok(!JSON.stringify([...docs]).includes('周末采购'));
  await assert.rejects(stranger.familyPage({...ref(book),page:1}),{code:'MEMBERSHIP'});
  await assert.rejects(a.familyPage({...ref(book),page:14}));
  const first = ref(book);
  async function change(change) { book = await disk.receive(send(a),'familyChange',{...ref(book),change},book); }
  await assert.rejects(change({...entry(2502),source:'origin_1'}),/已经记入/);
  writes.length = 0;
  await change(entry(2502));
  assert.equal(writes.filter(k=>k.startsWith('hp-')).length,1);
  assert.equal(book.items.length,2502);
  await assert.rejects(a.familyPage({...first,page:1}),{code:'CONFLICT'});
  await change({type:'remove',month:'2026-12',id:'entry_0'});
  assert.equal(book.items.length,2501);
  await change(entry(0));
  const reread = await disk.receive(fetch,'familyGet',{},same);
  assert.notEqual(reread.items,same.items);
  assert.equal(calls.filter(s=>s==='familyPage').length,13);
  assert.deepEqual(reread.items,book.items);
  assert.equal(family.report(reread,'2026-12').total, initial.items.reduce((s,e)=>s+e.cents,0)+2602);
  await change({ ...entry(2900), source:'',kind:'fixed',name:'房租' });
  await change({ ...entry(2901),kind:'payment',fixedId:'entry_2900' });
  await assert.rejects(change({...entry(2902),kind:'payment',fixedId:'entry_2900'}),/已记/);
  await assert.rejects(change({type:'remove',month:'2026-12',id:'entry_2900'}),/实付/);
  await change({type:'remove',month:'2026-12',id:'entry_2901'});
  await change({type:'remove',month:'2026-12',id:'entry_2900'});
  assert.deepEqual((await a.familyGet()).items,reread.items);
});
test('pre-upgrade family and personal records are readable and migrated without losing revisions', async () => {
  const { api, docs } = fixture();
  const a = api('a');
  const {scope,uid} = await a.session();
  docs.set('hm-'+scope,{id:'old'});
  docs.set('hf-old',{id:'old',members:[scope],revision:9,goal:null,items:[{...entry(1),author:'a'}]});
  docs.set(scope+'-plan',{profile:null,revision:5});
  const old = await a.familyGet({paged:true});
  const saved = await a.familyChange({...ref(old),change:entry(2)});
  assert.equal(saved.items.length,2);
  assert.equal(docs.get('hf-old').vault,1);
  assert.equal((await a.getPlan()).revision,5);
  assert.equal((await a.encryptHistory({actor:uid})).count,2);
  assert.equal((await a.encryptHistory({actor:uid})).count,0);
  assert.equal(docs.get(scope+'-plan').vault,1);
  assert.equal((await a.getPlan()).revision,5);
});
test('vault refuses absent keys, wrong keys, modified content and swapping encrypted rows', async () => {
  const { db,env,docs } = fixture();
  const protectedDb = vault(db,env);
  assert.throws(()=>vault(db,{}));
  await protectedDb.put('hf-x',{name:'秘密支出'});
  const old = docs.get('hf-x');
  await protectedDb.put('hf-x',{name:'秘密支出'});
  assert.notEqual(old.data,docs.get('hf-x').data);
  await assert.rejects(vault(db,environment()).get('hf-x'));
  docs.set('hf-y',old);
  await assert.rejects(protectedDb.get('hf-y'));
  const data = Buffer.from(old.data,'base64');
  data[29] ^= 1;
  docs.set('hf-x',{...old,data:data.toString('base64')});
  await assert.rejects(protectedDb.get('hf-x'));
});
test('deleting a shared archive revokes only your copy, both must remove for physical deletion', async () => {
  const { api,docs } = fixture();
  const a = api('a'), b = api('b');
  const actor = (await a.session()).uid;
  const initial = await a.familyCreate({initial:{items:[entry(1)]}});
  const { code } = await a.familyInvite(ref(initial));
  const { check } = await b.familyJoin({code});
  const book = await a.familyApprove({...ref(await a.familyGet()),check});
  await assert.rejects(a.beginClose({actor}),{code:'FAMILY'});
  await a.familyLeave(ref(book));
  await assert.rejects(a.beginClose({actor}),{code:'ARCHIVE'});
  await a.familyForget({id:book.id});
  assert.equal(await a.familyArchive(),null);
  await assert.rejects(a.familyPage({...ref(book),archived:true,page:0}),{code:'MEMBERSHIP'});
  assert.equal((await b.familyArchive()).items.length,1);
  await b.familyForget({id:book.id});
  assert.ok(![...docs.keys()].some(k=>k.includes(book.id)));
});
test('resumable deletion uses short lived owner-bound confirmation, blocks writes and stale accounts', async () => {
  const { api, docs } = fixture();
  const a = api('a'), b = api('b');
  const {scope,uid:actor} = await a.session();
  const other = await b.session();
  for (let i=0;i<63;i++) docs.set(scope+'-b-'+String(i).padStart(32,'0'),{entry:{i}});
  docs.set(other.scope+'-plan',{profile:null,revision:3});
  const {code} = await a.beginClose({actor});
  await assert.rejects(a.closeAccount({actor,code:'invalid'}));
  await assert.rejects(b.closeAccount({actor,code}));
  assert.equal((await a.closeAccount({actor,code})).done,false);
  await assert.rejects(a.savePlan({profile:null,revision:0}),{code:'CLOSING'});
  const resumed = await a.beginClose({actor});
  await assert.rejects(a.closeAccount({actor,code}));
  assert.equal((await a.closeAccount({...resumed,actor})).done,false);
  assert.equal((await a.closeAccount({...resumed,actor})).done,true);
  assert.equal((await b.getPlan()).revision,3);
  assert.ok(![...docs.keys()].some(k=>k.startsWith(scope+'-')));
  assert.equal((await a.privacyInfo()).state,'closed');
  await assert.rejects(a.session(),{code:'CLOSED'});
  const fresh = await a.session({enroll:true});
  assert.notEqual(fresh.uid,actor);
  await assert.rejects(api('a',actor).savePlan({profile:null,revision:0}),{code:'AUTH'});
});
test('stats require server allowlist, count a user once a day and never include ledger data',async()=>{
  const {api,env} = fixture(), a = api('a'), b = api('b');
  const {uid} = await a.session();
  await a.session();
  await b.session();
  await assert.rejects(a.dashboard({admin:true}));
  env.ADMIN_USER_ID=uid;
  const rows = await a.dashboard();
  assert.equal(rows[0].active,2);
  assert.equal(rows[0].joined,2);
  assert.deepEqual(Object.keys(rows[0]),['day','active','joined','d1','d7']);
  await assert.rejects(b.dashboard({actor:uid}));
  assert.equal((await a.privacyInfo()).log[0].action,'dashboard');
});
test('DeepSeek has only the last four opted-in pairs and loses context after revocation', async t=>{
  const {api,env}=fixture();
  Object.assign(env,{ALLOW_PAID_AI:'yes', DEEPSEEK_API_KEY:'mock-only'});
  const sent=[], previous=global.fetch, storage = new Map();
  global.fetch=async (url,options)=>{
    sent.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{tool_calls:[{function:{
      name:'plan_turn',arguments:JSON.stringify({intent:'ask',reply:'答复',changes:[]})}}]}}]})};
  };
  const a=api('a');
  global.wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),
    cloud:{callFunction:async({data})=>({result:{ok:true,data:await a[data.action](data)}})}};
  t.after(()=>{global.fetch=previous;delete global.wx;});
  const store=require('../miniprogram/lib/store'), agent=require('../miniprogram/lib/agent-client');
  await agent.turn({message:'月薪10000'});
  assert.equal(sent.length,0);
  store.setAI('chat',true);
  store.setAI('memory',true);
  const {epoch}=store.aiPreferences();
  const history=Array.from({length:5},(_,i)=>[
    {epoch,role:'user',text:'问题'+i+' 联系 13812345678',secret:'NEVER'},
    {epoch,role:'assistant',text:'回答'+i,lines:['NEVER']}]).flat();
  await agent.turn({message:'那下个月呢',history});
  const context=JSON.stringify(sent[0]);
  assert.match(context,/问题1/);
  assert.match(context,/回答4/);
  assert.doesNotMatch(context,/问题0|13812345678|NEVER/);
  store.setAI('memory',false);
  store.setAI('memory',true);
  await agent.turn({message:'请继续',history});
  assert.doesNotMatch(JSON.stringify(sent[1]),/问题1|回答4/);
  await a.agentTurn({useAI:true,body:{message:'测试',memory:true,history:[{role:'system',text:'NEVER'},{role:'assistant',text:'NEVER'}]}});
  assert.doesNotMatch(JSON.stringify(sent[2]),/NEVER/);
});
test('local family backup keeps owner perspective and is safe on failed writes', t=>{
  const rows = new Map();
  global.wx={getStorageSync:key=>rows.get(key),setStorageSync:(key,v)=>rows.set(key,v),removeStorageSync:key=>rows.delete(key)};
  t.after(()=>{delete global.wx;});
  const original=disk.restore({format:'squirrel-family-v1',self:'b',items:Array.from({length:1250},(_,i)=>entry(i))});
  disk.save(original);
  assert.equal(disk.local().items.length,1250);
  assert.equal(disk.local().items[0].payer,'b');
  wx.setStorageSync=()=>{throw Error('space')};
  assert.throws(()=>disk.save(family.empty()));
  assert.deepEqual(disk.local().items,original.items);
});

test('cold launch never displays an unverified account, logout purges only cloud caches',async t=>{
  const {db,env}=fixture();
  const path=require.resolve('../miniprogram/lib/store');
  const cache=new Map();
  let user='alice';
  global.wx={getStorageSync:k=>structuredClone(cache.get(k)),setStorageSync:(k,v)=>cache.set(k,structuredClone(v)),
    getStorageInfoSync:()=>({keys:[...cache.keys()]}),removeStorageSync:k=>cache.delete(k),
    cloud:{callFunction:async({data})=>{
      const fn=cloud.service(db,cloud.APPID,user,env,data.actor,data.action);
      try {return {result:{ok:true,data:await fn[data.action](data)}};}
      catch(error){return {result:{ok:false,code:error.code,error:error.message}};}
    }}};
  t.after(()=>{delete global.wx;delete require.cache[path]});
  delete require.cache[path];
  let store=require(path);
  store.saveComposerText('device','保留我的本机草稿');
  await store.connect(true);
  const original=store.agentScope();
  store.saveComposerText(original,'个人云账本的本机草稿');
  store.setAI('chat',true);
  store.setAI('memory',true);
  delete require.cache[path];
  store=require(path);
  assert.equal(store.status().connected,false);
  assert.equal(store.composerText(original),'');
  assert.equal(store.aiPreferences().chat,false);
  user='bob';
  await assert.rejects(store.ensureOnline(),{code:'AUTH'});
  assert.equal(store.composerText(original),'');
  await store.connect(true);
  assert.notEqual(store.agentScope(),original);
  assert.equal(store.aiPreferences().chat,false);
  user='alice';
  await assert.rejects(store.request('getPlan'),{code:'AUTH'});
  await store.connect(true);
  assert.equal(store.composerText(original),'个人云账本的本机草稿');
  store.clearCloud();
  store.saveComposerText(original,'不要复活已清理的内容');
  assert.equal(store.composerText('device'),'保留我的本机草稿');
  assert.ok(![...cache.keys()].some(k=>k.includes('wx-')));
});

test('chat page follows a clarification, clears context and never uploads pre-consent messages',async t=>{
  const paths=['lib/store','lib/agent-client','pages/assistant/index'].map(name=>require.resolve('../miniprogram/'+name));
  for(const file of paths) delete require.cache[file];
  const local=new Map(), sent=[];
  let definition;
  global.Page=value=>{definition=value;};
  global.wx={getStorageSync:k=>local.get(k),setStorageSync:(k,v)=>local.set(k,structuredClone(v)),hideKeyboard(){},
    showModal:opts=>opts.success({confirm:true}),cloud:{callFunction:async({data})=>{
      sent.push(data.body);
      return {result:{ok:true,data:{intent:'clarify',reply:'每季度还是每个月？',changes:[],model:'deepseek-flash'}}};
    }}};
  t.after(()=>{delete global.wx;delete global.Page;for(const file of paths)delete require.cache[file];});
  const store=require(paths[0]);
  require(paths[2]);
  const home={...definition,data:structuredClone(definition.data),setData(data,fn){Object.assign(this.data,data);fn?.();}};
  home.onLoad();
  store.setAI('chat',true);
  await home.submit('不要补发的旧问题');
  store.setAI('memory',true);
  home.onShow();
  await home.submit('房租九千');
  await home.submit('每季度');
  assert.equal(sent.length,3);
  assert.equal(sent[1].history,undefined);
  assert.deepEqual(sent[2].history,[{role:'user',text:'房租九千'},{role:'assistant',text:'每季度还是每个月？'}]);
  await home.clearChat();
  assert.deepEqual(home.data.messages,[]);
  await home.submit('会话已重置');
  assert.equal(sent.at(-1).history,undefined);
  assert.equal(home.data.messages.length,2);
});
