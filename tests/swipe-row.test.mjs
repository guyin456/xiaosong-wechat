import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const view=require('../miniprogram/lib/ledger-view');
let definition;
globalThis.Component=d=>{definition=d;};
require('../miniprogram/components/swipe-row/index.js');
delete globalThis.Component;
const touch=(clientX,clientY=25)=>({touches:[{clientX,clientY}]});
function createRow(t,primary='不计入净资产',destructive='删除'){
  globalThis.wx={getWindowInfo:()=>({windowWidth:375})};
  const row={...definition.methods,data:{...definition.data,primary,destructive},events:[],
    setData(p){Object.assign(this.data,p);}, triggerEvent(type){this.events.push(type);}};
  t.after(()=>{definition.lifetimes.detached.call(row);delete globalThis.wx;});
  return row;
}
test('a full swipe only reveals actions, tapping an action runs it once, and another row closes the first',t=>{
  const account=createRow(t), bill=createRow(t,'更多');
  account.start(touch(330));account.move(touch(250));
  assert.equal(account.data.offset,160);
  account.move(touch(2));account.end();account.activate();
  assert.equal(account.data.opened,true);
  assert.equal(account.data.offset,336);
  assert.deepEqual(account.events,[]);
  bill.start(touch(315));bill.end({changedTouches:touch(152).touches});
  assert.equal(account.data.opened,false);
  assert.equal(bill.data.offset,256);
  const remove={currentTarget:{dataset:{event:'remove'}}};
  bill.action(remove);bill.action(remove);
  assert.deepEqual(bill.events,['remove']);
  assert.equal(bill.data.offset,0);
  account.start(touch(230));account.hold();account.end();account.activate();
  assert.equal(account.data.opened,true);
  account.action({currentTarget:{dataset:{event:'primary'}}});
  assert.deepEqual(account.events,['primary']);
});
test('short drags, scrolling, tapping outside, cancel and right swipe never edit or delete',t=>{
  const row=createRow(t,'');
  for(const [x,y] of [[272,25],[230,130],[320,25]]){
    row.start(touch(290));row.move(touch(x,y));row.end();row.activate();
    assert.equal(row.data.offset,0);
  }
  row.start(touch(300));row.move(touch(160));row.cancel();
  assert.equal(row.data.offset,0);
  row.hold();row.start(touch(30));row.move(touch(140));row.end();
  assert.equal(row.data.offset,0);
  row.hold();row.start(touch(22));row.end();row.activate();
  assert.equal(row.data.opened,false);
  assert.deepEqual(row.events,[]);
  row.start(touch(150));row.end();row.activate();
  assert.deepEqual(row.events,['activate']);
  row.data.disabled=true;
  row.start(touch(155));row.hold();row.activate();
  assert.deepEqual(row.events,['activate']);
});
test('day headings count refunds once, omit transfers, and include rows on other pages',()=>{
  const today='2027-01-02';
  const rows=Array.from({length:7},(_,i)=>({date:today,cents:100,categoryPath:'购物 / 衣服',key:'manual:mtest00'+i,source:'manual',channel:'cash',reportKind:i?'expense':'refund'}));
  rows.push({...rows[1],key:'wechat:last',date:'2027-01-01',cents:300,reportKind:'refund'});
  const tools={moves:{a:{cents:20000,day:today,from:'a',to:'b'}}};
  const page=i=>view.recentPage(rows,today,{key:'month',start:'2027-01-01',end:today},i,tools).recent;
  assert.equal(page(0)[0].daySummary,'支 ¥5');
  assert.match(page(0)[0].dayTitle,/今天/);
  assert.equal(page(0)[1].dayTitle,undefined);
  assert.equal(page(1)[0].daySummary,'支 ¥5');
  assert.equal(page(1).at(-1).daySummary,'退 ¥3');
  assert.match(page(1).at(-1).dayTitle,/昨天/);
});
