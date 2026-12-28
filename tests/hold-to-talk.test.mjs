import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import voice from '../miniprogram/lib/hold-to-talk.js';

const require = createRequire(import.meta.url);
const point = (y, id = 1) => ({ identifier: id, clientY: y });
const down = (y = 400) => ({ touches: [point(y)] });
const up = (y = 400) => ({ changedTouches: [point(y)] });

function recorder() {
  let time = 0;
  const events = {}, removed = [], ready = [], states = [];
  const manager = {
    starts: 0, stops: 0,
    onStart: (fn) => { events.start = fn; },
    onStop: (fn) => { events.stop = fn; },
    onError: (fn) => { events.error = fn; },
    onInterruptionBegin: (fn) => { events.interrupt = fn; },
    start(opts) { this.starts++; assert.equal(opts.format, 'mp3'); },
    stop() { this.stops++; },
  };
  const api = {
    getSetting: ({ success }) => success({ authSetting: { 'scope.record': true } }),
    getRecorderManager: () => manager,
    getFileSystemManager: () => ({ unlink: ({ filePath }) => removed.push(filePath) }),
  };
  const owner = { ready: (path) => ready.push(path), state: (phase, msg) => states.push([phase, msg]) };
  return { hold: voice.createHold(api, () => time), owner, events, api, manager, ready, removed, states,
    wait: (ms) => { time += ms; }, stopped: (duration = 900) => events.stop({ tempFilePath: 'clip', duration }) };
}

test('release transcribes once, sliding back restores recording, and the time limit waits for release', async () => {
  const { hold, owner, events, ready, states, manager, wait, stopped } = recorder();
  await hold.start(owner, down());
  events.start();
  hold.move(owner, down(350));
  assert.equal(states.at(-1)[0], 'recording');
  hold.move(owner, down(325));
  assert.equal(states.at(-1)[0], 'cancel');
  hold.move(owner, down(390));
  assert.equal(states.at(-1)[0], 'recording');
  wait(900);
  hold.end(owner, { changedTouches: [point(400, 2)] });
  assert.equal(manager.stops, 0);
  hold.end(owner, up());
  hold.end(owner, up());
  assert.equal(manager.stops, 1);
  assert.deepEqual(ready, []);
  stopped();
  assert.deepEqual(ready, ['clip']);
  await hold.start(owner, down());
  events.start();
  wait(45000);
  stopped(45000);
  assert.equal(states.at(-1)[0], 'full');
  assert.equal(ready.length, 1);
  hold.end(owner, up());
  assert.equal(ready.length, 2);
});

test('swipe to cancel, quick release before recorder startup and OS interruptions discard the audio', async () => {
  const { hold, owner, events, removed, ready, manager, wait, stopped } = recorder();
  await hold.start(owner, down());
  events.start();
  wait(1200);
  hold.end(owner, up(320));
  stopped();
  await hold.start(owner, down());
  wait(35);
  hold.end(owner, up());
  events.start();
  stopped(80);
  await hold.start(owner, down());
  events.start();
  wait(600);
  events.interrupt();
  stopped();
  await hold.start(owner, down());
  events.start();
  stopped(600); // Platforms that emit only stop when the microphone is interrupted.
  assert.equal(manager.stops, 3);
  assert.equal(removed.length, 4);
  assert.deepEqual(ready, []);
});

test('a microphone prompt cannot start a recording after the finger has lifted', async () => {
  const { hold, owner, api, manager, ready } = recorder();
  api.getSetting = ({ success }) => success({ authSetting: {} });
  let consent;
  api.authorize = ({ success }) => { consent = success; };
  const start = hold.start(owner, down());
  await Promise.resolve();
  hold.end(owner, up());
  consent();
  await start;
  assert.equal(manager.starts, 0);
  assert.deepEqual(ready, []);
});

test('the page retains recordings for retry, appends editable text and sends only the confirmed draft', async (t) => {
  let definition, online = false, transcriptions = 0;
  const sent = [], removed = [], storage = new Map();
  global.Page = (d) => { definition = d; };
  global.wx = {
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    hideKeyboard() {},
    scanCode() { assert.fail('No computer pairing'); },
    getFileSystemManager: () => ({
      readFile: ({ success }) => success({ data: 'dGVzdA==' }),
      unlink: ({ filePath }) => removed.push(filePath),
    }),
  };
  const agent = require('../miniprogram/lib/agent-client');
  const store = require('../miniprogram/lib/store');
  const original = { ...agent };
  t.after(() => { Object.assign(agent, original); delete global.Page; delete global.wx; });
  agent.voiceAvailable = () => true;
  agent.dictate = async (msg) => {
    transcriptions++;
    assert.equal(msg.format, 'mp3');
    if (!online) throw new Error('没有连到语音服务。');
    return { text: '房租四千。' };
  };
  agent.turn = async (body) => {
    sent.push(body.message);
    assert.equal(body.audio, undefined);
    return { intent: 'ask', reply: '收到。', changes: [] };
  };
  require('../miniprogram/pages/assistant/index');
  const home = { ...definition, data: structuredClone(definition.data),
    setData(patch, cb) { Object.assign(this.data, patch); cb?.(); } };
  home.onLoad();
  home.edit({ detail: { value: '已有草稿' } });
  await home.clipReady('first.mp3');
  assert.equal(home.data.voicePhase, 'pending');
  assert.equal(transcriptions, 1);
  assert.deepEqual(removed, []);
  assert.match(home.data.voiceNote, /没有连到/);
  online = true;
  await home.transcribeVoice();
  assert.equal(transcriptions, 2);
  assert.deepEqual(removed, ['first.mp3']);
  assert.equal(home.data.inputValue, '已有草稿\n房租四千。');
  assert.equal(store.status().revision, 0);
  assert.deepEqual(sent, []);
  home.blur({ detail: { value: '房租 4800' } });
  await home.send({ detail: { value: { message: '房租 4800' } } });
  assert.deepEqual(sent, ['房租 4800']);
  assert.equal(store.composerText('device'), '');
});
