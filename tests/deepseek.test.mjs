import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { service, APPID } from '../cloudfunctions/wealth/service.js';
const require = createRequire(import.meta.url);
const key = 'test-credential';
const enabled = { ALLOW_PAID_AI: 'yes', DEEPSEEK_API_KEY: key };
function setup(t, handle) {
  const docs = new Map(), sent = [];
  const db = {
    async get(id) { return structuredClone(docs.get(id)); },
    async put(id, data) { docs.set(id, structuredClone(data)); },
    async transaction(fn) { return fn(db); },
    async range(prefix) { return [...docs].filter(([id]) => id.startsWith(prefix)).map(([,v]) => structuredClone(v)); },
  };
  const api = (env = enabled, user = 'one') => service(db, APPID, user, env);
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  global.fetch = async (url, options) => {
    const data = { url, ...options, body: options.body && JSON.parse(options.body) };
    sent.push(data);
    const result = await handle?.(data);
    return { ok: !result?.error, status: result?.error || 200, json: async () => result };
  };
  return { api, sent, docs };
}
const mock = (msg) => ({ choices:[{finish_reason: 'stop', message:msg}] });
const answer = (data) => mock({ tool_calls:[{function:{name:'plan_turn',arguments:JSON.stringify(data)}}] });
const event = { useAI: true, body: { message:'我这月还能存多少钱？' } };
const entry = { key:'wechat:demo', date:'2026-12-15', source:'wechat', cents:7061, kind:'expense', category:'待分类', merchant:'小松测试店', description:'联系方式 13812345678' };

test('DeepSeek needs a server key, explicit billing flag and client opt-in. Status never discloses key', async (t) => {
  const { api, sent } = setup(t, () => ({data:[{id:'deepseek-flash'}]}));
  const missing = api({}), disabled = api({DEEPSEEK_API_KEY:key});
  assert.equal((await missing.aiStatus({verify:true})).state,'missing');
  assert.equal((await disabled.aiStatus({verify:true})).state,'disabled');
  await disabled.agentTurn(event);
  await missing.agentTurn(event);
  await api().agentTurn({body:event.body});
  const ready = await api().aiStatus();
  assert.equal(ready.state,'ready');
  assert.equal(sent.length,0);
  const reply = await api().aiStatus({verify:true});
  assert.deepEqual(reply,{state:'ready',verified:true,model:'deepseek-flash'});
  assert.equal(sent[0].url,'https://api.deepseek.com/models');
  assert.equal(sent[0].method,'GET');
  assert.equal(sent[0].body,undefined);
  assert.equal(sent[0].headers.Authorization, 'Bearer ' + key);
});
test('Flash chat sends only selected summaries, private details stay out, and hypothetical plans are read-only', async (t) => {
  const {api,sent} = setup(t, () => answer({intent:'update',reply:'先核对一下。',changes:[{op:'fact',key:'pay',value:'9000'}]}));
  const body = {message:'如果我月薪9000，能存多少钱？联系 13812345678', history:[{text:'PRIVATE'}],
    draft:{items:[{kind:'rent',months:3,name:'PRIVATE'}]}, bills:{month:'2026-12',net:'¥30',rows:['PRIVATE'],categories:[['餐饮',30,'PRIVATE']]},
    previous:{month:'2026-11',net:'¥15',name:'PRIVATE'}};
  const reply = await api().agentTurn({body, useAI:true});
  assert.equal(reply.model,'deepseek-flash');
  assert.deepEqual(reply.changes,[]);
  const first = sent[0];
  assert.equal(first.url,'https://api.deepseek.com/chat/completions');
  assert.equal(first.body.model,'deepseek-flash');
  assert.equal(first.body.tool_choice.function.name,'plan_turn');
  assert.equal(first.redirect,'error');
  assert.doesNotMatch(JSON.stringify(first.body),/PRIVATE|13812345678|test-credential/);
  assert.match(JSON.stringify(first.body),/2026-11/);
  assert.equal((await api().agentTurn({ body:{message:'月薪9000'},useAI:true })).changes[0].key,'pay');
});
test('auth, balance, rate, timeout and malformed responses use the basic planner, without echoing provider content', async (t) => {
  const responses = [401,402,429,'timeout',200,401];
  const {api} = setup(t, () => {
    const code = responses.shift();
    if (code === 'timeout') throw Object.assign(new Error(key), {name:'TimeoutError'});
    return code === 200 ? mock({content:key}) : {error:code,reason:key};
  });
  for (const expected of [/密钥/,/余额/,/频繁/,/超时/,/不可用/]) {
    const response = await api().agentTurn(event);
    assert.match(response.fallback,expected);
    assert.doesNotMatch(JSON.stringify(response),/test-credential/);
  }
  await assert.rejects(api().aiStatus({verify:true}),/检查云端密钥/);
});
test('classification follows committed import, excludes other accounts, and preserves corrections', async (t) => {
  const {api,sent} = setup(t, () => mock({content:'{"results":["餐饮"]}'}));
  const a = api();
  const {pendingKeys} = await a.importBills({entries:[entry]});
  assert.deepEqual(pendingKeys,[entry.key]);
  assert.deepEqual((await a.importBills({entries:[entry]})).pendingKeys,[]);
  const job = {keys:pendingKeys,useAI:true};
  await a.classifyBills({keys:pendingKeys});
  await api(enabled,'other').classifyBills(job);
  assert.equal(sent.length,0);
  const classified = await a.classifyBills(job);
  assert.equal(classified.entries[0].category,'餐饮');
  assert.equal(classified.entries[0].cents,7061);
  assert.doesNotMatch(JSON.stringify(sent[0].body),/13812345678|wechat:demo|7061|2026-12/);
  await a.correct({ key:entry.key,field:'chosenCategory',value:'交通出行' });
  await a.classifyBills(job);
  assert.equal(sent.length,1);
  assert.equal((await a.listBills({})).entries[0].chosenCategory,'交通出行');
});
test('manual edits made during a model call take precedence over the model suggestion', async (t) => {
  const { api } = setup(t, async () => {
    await api().correct({key:entry.key, field:'chosenCategory',value:'交通出行'});
    return mock({content:'{"results":["餐饮"]}'});
  });
  const saved = await api().importBills({entries:[entry]});
  const response = await api().classifyBills({keys:saved.pendingKeys,useAI:true});
  assert.deepEqual(response.entries,[]);
  const record = (await api().listBills({})).entries[0];
  assert.equal(record.chosenCategory,'交通出行');
  assert.equal(record.category,'待分类');
});
test('incomplete batch replies are rejected without partial edits', async (t) => {
  const { api } = setup(t, () => mock({content:'{"results":["餐饮"]}'}));
  const saved = await api().importBills({entries:[entry,{...entry,key:'wechat:second',merchant:'其他测试店'}]});
  assert.equal((await api().classifyBills({keys:saved.pendingKeys,useAI:true})).unavailable,true);
  assert.ok((await api().listBills({})).entries.every((item)=>item.category==='待分类'));
});
test('classification errors leave imported rows usable and shared request budget is enforced', async (t) => {
  const {api,sent} = setup(t, () => ({error:402}));
  const a = api();
  const {pendingKeys} = await a.importBills({entries:[entry]});
  assert.equal((await a.classifyBills({keys:pendingKeys,useAI:true})).unavailable,true);
  assert.equal((await a.listBills({})).entries[0].category,'待分类');
  for (let i=0; i<60; i++) await api().agentTurn(event);
  assert.equal(sent.length,60);
  for (let i=0; i<60; i++) await api(enabled,'two').agentTurn(event);
  assert.match((await api(enabled,'third').agentTurn(event)).fallback,/次数/);
  assert.equal(sent.length,120);
});
test('mini program settings use per-ledger consent, can verify and fall back without losing saved imports',async(t)=>{
  const {api} = setup(t, ({method}) => method === 'GET' ? {data:[{id:'deepseek-flash'}]} : {error:402});
  let page;
  const cache = new Map();
  globalThis.Page = (value) => {page=value};
  globalThis.wx = {
    getStorageSync: (k)=>structuredClone(cache.get(k)), setStorageSync:(k,v)=>cache.set(k,structuredClone(v)),
    removeStorageSync:(k)=>cache.delete(k), showModal: (opt)=>opt.success({confirm:true}),
    cloud:{ callFunction: async ({data})=>({result:{ok:true,data:await api()[data.action](data)}}) },
  };
  t.after(()=>{delete globalThis.wx;delete globalThis.Page;});
  const store = require('../miniprogram/lib/store');
  const client = require('../miniprogram/lib/agent-client');
  require('../miniprogram/pages/account/index');
  page.setData = (patch)=>Object.assign(page.data,patch);
  page.refresh();
  await page.checkAI();
  await page.checkAI({});
  assert.match(page.data.aiStatus,/验证通过/);
  const toggle = (key)=>page.toggleAI({currentTarget:{dataset:{key}}});
  await toggle('chat');
  assert.match((await client.turn(event.body)).fallback,/余额/);
  await store.connect();
  page.refresh();
  assert.equal(page.data.ai.chat,false);
  await toggle('classify');
  const report = await store.importEntries([entry]);
  assert.equal(report.cloudFallback,true);
  assert.equal(store.ledger().length,1);
  assert.doesNotMatch(JSON.stringify([...cache]),/test-credential/);
});

test('agent expense classification sends a masked note only, never accepts arbitrary paths or tool-provided amounts',async t=>{
  let path='餐饮 / 咖啡';
  const {api,sent,docs}=setup(t,()=>mock({content:JSON.stringify({path,cents:5,share:true})}));
  const body={task:'expenseCategory',message:'浓缩特调 13812345678',history:[{text:'私人聊天'}],plan:{income:9999}};
  assert.deepEqual(await api().agentTurn({body,useAI:false}),{path:''});
  assert.equal(sent.length,0);
  assert.deepEqual(await api().agentTurn({body,useAI:true}),{path:'餐饮 / 咖啡'});
  const payload=JSON.stringify(sent[0].body);
  assert.doesNotMatch(payload,/13812345678|私人聊天|9999/);
  assert.match(payload,/浓缩特调/);
  path='家庭 / 秘密分类';
  assert.deepEqual(await api().agentTurn({body,useAI:true}),{path:''});
  assert.ok(![...docs.keys()].some(key=>key.endsWith('-journal')));
});
