const theme = require('./theme');
const { cloudEnv } = require('../config');
const { interpret } = require('./basic-plan');
const store = require('./store');
const personal = require('./personal');

async function chooseAssistant({ firstSend = false, current = () => true } = {}) {
  if (!cloudEnv || !wx.cloud || typeof wx.showModal !== 'function') return false;
  if (store.status().cloud && !store.status().connected) throw new Error('请先连接微信账本。');
  const scope = store.agentScope(), version = store.chatVersion();
  const before = store.aiPreferences();
  const check = () => {
    const now = store.aiPreferences();
    if (!current() || scope !== store.agentScope() || version !== store.chatVersion() ||
        now.chat !== before.chat || now.planning !== before.planning || now.epoch !== before.epoch ||
        (firstSend && !store.needsAssistantChoice()))
      throw new Error('账本或助手设置已变更，请重新操作。');
  };
  if (firstSend) {
    if (!store.needsAssistantChoice()) return false;
    // The readiness check contains no text, budget or conversation history.
    let status;
    try { status = await store.request('aiStatus'); } catch { status = null; }
    check();
    if (status?.state !== 'ready') return false;
  }
  const choice = await new Promise(resolve => wx.showModal({
    title:'开启专属助手？',
    content:'一起开启智能对话、专属规划和连续对话。DeepSeek 会收到当次文字、收入与固定开支、预算测算、相关消费汇总及开启后最近 4 轮问答。不会补发旧聊天。\n\n按用量计费。除另有书面约定，输入输出经加密、去标识化后可能用于模型训练。可在「我的」关闭。',
    confirmText:'同意开启', cancelText:firstSend ? '本机处理' : '取消', confirmColor:theme.primary,
    success: result => resolve(result.confirm === true ? 'enable' : result.cancel === true ? 'local' : 'dismiss'),
    fail: () => resolve('dismiss'),
  }));
  check();
  if (choice === 'enable') store.enableAssistant();
  else if (firstSend && choice === 'local') store.setAI('chat', false);
  else if (firstSend) throw new Error('未选择处理方式，文字已保留，请重新发送。');
  return choice === 'enable';
}

async function turn(body) {
  const { scenario, summary, bills, draft } = body;
  // Keep date numbers out of amount fields, and distinguish targets from current balances.
  const message = body.message
    .replace(/(?:目标\s*存款|存款\s*目标)/g, '存钱目标')
    .replace(/(\d{4}[-年]\d{1,2}[-月]\d{1,2})/g, '，$1')
    .replace(/房租\s*(?:季付|每季度)\s*(?=[零一二两三四五六七八九十百千万\d])/g, '每季度房租');
  const prefs = store.aiPreferences();
  const useAI = prefs.chat;
  if (!useAI) return interpret({ ...body, message });
  const fallback = (data) => ({
    ...interpret(data), ...(useAI && { fallback: '云端暂时无法连接' }),
  });
  if (!cloudEnv || !wx.cloud) return fallback({ ...body, message });
  const items = (draft?.items || []).filter((item) => item.kind === 'rent')
    .map(({ kind, months }) => ({ kind, months }));
  const required = {
    message, scenario,
    summary: summary ? { monthly: summary.monthly } : null,
    bills: bills ? { net: bills.net, month: bills.month } : null,
    draft: { items },
  };
  // Do not attach an unsolicited general assessment to a budgeting prompt.
  if (personal.planningQuestion(message) && !/买|大件|购置|花[费掉]?\s*\d|目标|存款/.test(message))
    required.scenario = null;
  if (prefs.planning) {
    const state = store.status();
    const snapshot = personal.summarize(state.profile, state.starter, personal.monthFor(message));
    if (snapshot) {
      required.personalized = true;
      required.plan = snapshot;
    }
  }
  if (prefs.memory && Array.isArray(body.history)) {
    const recent = [];
    for (const message of body.history.slice(-8).reverse()) {
      if (message.epoch !== prefs.epoch || message.role !== (recent.length % 2 ? 'user' : 'assistant')) break;
      recent.unshift({ role: message.role, text: String(message.text || '').slice(0, 320) });
    }
    if (recent.length % 2) recent.shift();
    if (recent.length) { required.history = recent; required.memory = true; }
  }
  if (useAI && bills) {
    required.bills.categories = bills.categories;
    if (bills.previous) required.previous = bills.previous;
  }
  try {
    const reply = await store.request('agentTurn', { body: required, useAI });
    if (reply.fallback && prefs.planning)
      return { ...interpret({ ...body, message }), fallback:reply.fallback };
    return reply;
  } catch (error) {
    if (error.code) throw error;
    return fallback({ ...body, message });
  }
}
async function speech(body) {
  if (!cloudEnv || !wx.cloud) throw new Error('云端语音尚未连接，请用键盘听写。');
  let response;
  try {
    response = await wx.cloud.callFunction({ name: 'speech', data: body });
  } catch (error) {
    if (/-504003|timed out/.test(error.errMsg || error.message || '') && body.audio.length > 18000) {
      return { text: await parts(body, Math.ceil(body.audio.length / 8) * 4) };
    }
    throw new Error('语音服务暂时无法连接，请重试或用键盘听写。');
  }
  if (!response.result?.ok) throw new Error(response.result?.error || '转写失败，请重试。');
  return response.result.data;
}
function stitch(first, second) {
  for (let length = Math.min(10, first.length, second.length); length > 0; length--)
    if (first.endsWith(second.slice(0, length))) return first + second.slice(length);
  return first + second;
}
async function parts(body, width) {
  let text = '';
  const count = Math.ceil(body.audio.length / width);
  const size = Math.ceil(body.audio.length / count / 4) * 4;
  for (let start = 0; start < body.audio.length; start += size) {
    const audio = body.audio.slice(Math.max(0, start - 4608), start + size);
    const result = await speech({ format: 'mp3', audio });
    text = stitch(text, result.text || '');
  }
  return text;
}
async function dictate(body) {
  return { text: await parts(body, 40000) };
}
module.exports = { turn, chooseAssistant, dictate, voiceAvailable: () => !!cloudEnv && !!wx.cloud };
