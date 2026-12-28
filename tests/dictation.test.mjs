import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('keyboard dictation stays editable without pairing and only the explicitly sent text reaches the model', async (t) => {
  const storage = new Map();
  global.wx = {
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    hideKeyboard() {},
  };
  let definition;
  global.Page = (options) => { definition = options; };
  require('../miniprogram/pages/assistant/index');
  const start = () => {
    const page = {
      ...definition,
      data: structuredClone(definition.data),
      setData(patch, done) { Object.assign(this.data, patch); done?.(); },
    };
    page.onLoad();
    page.onShow();
    return page;
  };
  const agent = require('../miniprogram/lib/agent-client');
  const store = require('../miniprogram/lib/store');
  const original = { ...agent };
  t.after(() => {
    Object.assign(agent, original);
    delete global.wx;
    delete global.Page;
  });
  let scans = 0, online = false;
  const messages = [];
  global.wx.scanCode = () => { scans++; };
  agent.turn = async (request) => {
    assert.ok(!Object.hasOwn(request, 'audio'));
    messages.push(request.message);
    if (!online) throw new Error('没有连到云端。');
    return { intent: 'ask', reply: '收到了。', changes: [] };
  };
  const input = (value) => ({ detail: { value } });
  const form = (value) => ({ detail: { value: { message: value } } });

  const draft = start();
  draft.dictation();
  assert.equal(draft.data.focus, true);
  assert.equal(draft.data.dictationHint, true);
  draft.edit(input('每月房租四千'));
  // The IME owns the field while it is converting speech or composing Chinese characters.
  assert.equal(draft.data.inputValue, '');
  draft.blur(input('每月房租四千八'));
  draft.onHide();
  draft.onUnload();
  assert.equal(scans, 0);
  assert.equal(messages.length, 0);
  assert.equal(store.status().revision, 0);

  const home = start();
  assert.equal(home.data.inputValue, '每月房租四千八');
  home.openComposer('我想添加');
  assert.equal(home.data.text, '每月房租四千八');
  // A native form can contain a final IME correction that the last input event has not yet delivered.
  const finalText = '每月房租 4800，三个月一交';
  await home.send(form(finalText));
  assert.equal(scans, 0);
  assert.deepEqual(messages, [finalText]);
  assert.equal(home.data.error, '没有连到云端。');
  assert.equal(store.composerText('device'), finalText);
  assert.equal(store.status().revision, 0);

  online = true;
  await Promise.all([home.send(form(finalText)), home.send(form(finalText))]);
  assert.deepEqual(messages, [finalText, finalText]);
  assert.equal(scans, 0);
  assert.equal(store.status().revision, 1);
  assert.equal(store.agentState().messages.length, 2);
  assert.equal(store.agentState().messages[0].text, finalText);
  assert.equal(store.composerText('device'), '');
  assert.equal(start().data.hasText, false);
  const focused=start();
  focused.inputFocus({detail:{height:342}});
  focused.edit(input('我该怎么安排'));
  focused.startSendTouch();
  focused.blur(input('我该怎么安排？'));
  focused.keyboard({detail:{height:0}});
  assert.equal(focused.data.keyboardHeight,342);
  focused.endSendTouch();
  focused.tapSend();
  await focused.send(form('我该怎么安排？'));
  await new Promise(resolve=>setTimeout(resolve,110));
  assert.equal(focused.data.keyboardHeight,0);
  assert.equal(messages.filter(text=>text==='我该怎么安排？').length,1);
  focused.inputFocus({detail:{height:320}});
  focused.edit(input('有别的建议吗'));
  focused.tapSend();
  await new Promise(resolve=>setTimeout(resolve,110));
  assert.equal(messages.filter(text=>text==='有别的建议吗').length,1);
  focused.onUnload();
});
