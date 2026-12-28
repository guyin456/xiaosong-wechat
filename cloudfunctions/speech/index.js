const cloud = require('wx-server-sdk');
const { transcribe } = require('./voice');
const reject = (error) => ({ ok: false, error });
const calls = new Map();

function quota(identity) {
  const now = Date.now();
  for (const [person, window] of calls) if (window.reset <= now) calls.delete(person);
  const window = calls.get(identity) || { reset: now + 60000, count: 0 };
  window.count++;
  calls.set(identity, window);
  return window.count <= 40;
}

exports.main = async (event) => {
  const { APPID, OPENID } = cloud.getWXContext();
  if (APPID !== 'wxe43555aa79fc9974' || !OPENID) return reject('请在小松管钱中使用。');
  if (event?.format !== 'mp3' || typeof event.audio !== 'string' || !event.audio.length ||
    event.audio.length > 85000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(event.audio))
    return reject('语音片段过大，请分段录制。');
  try {
    if (!quota(OPENID)) return reject('语音请求密集，请稍后再试。');
    const text = await transcribe(event.audio);
    return { ok: true, data: { text } };
  } catch {
    return reject('语音暂时未能转成文字，请重试或用键盘听写。');
  }
};
