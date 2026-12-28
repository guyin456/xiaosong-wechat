// RecorderManager is shared by all pages. Keep one owner until its stop event arrives.
let shared;
const minimumMs = 320;
const cancelDistance = 54;

function touch(e, id, ending = false) {
  const points = ending ? e?.changedTouches : e?.touches;
  return Array.from(points || []).find((p) => id == null || p.identifier === id);
}
function removeClip(path, api = wx) {
  if (path) api.getFileSystemManager().unlink({ filePath: path, fail() {} });
}
async function microphone(api, isCurrent) {
  const setting = await new Promise((success, fail) => api.getSetting({ success, fail }));
  if (!isCurrent()) return false;
  const record = setting.authSetting?.['scope.record'];
  if (record === false) throw new Error('请在小程序设置里允许使用麦克风。');
  let prompted = false;
  if (api.getPrivacySetting && api.requirePrivacyAuthorize) {
    const privacy = await new Promise((success, fail) => api.getPrivacySetting({ success, fail }));
    if (!isCurrent()) return false;
    if (privacy.needAuthorization) {
      await new Promise((success, fail) => api.requirePrivacyAuthorize({ success, fail }));
      prompted = true;
    }
  }
  if (!isCurrent()) return prompted;
  if (!record) {
    await new Promise((success, fail) => api.authorize({ scope: 'scope.record', success, fail }));
    prompted = true;
  }
  return prompted;
}
function micError(error) {
  const detail = error?.errMsg || error?.message || '';
  if (/appid privacy api banned|scope is not declared|未声明|隐私接口未配置/i.test(detail))
    return ['微信尚未放行此版本的录音权限，可先用键盘听写。', 'privacy'];
  if (/privacy|隐私/i.test(detail)) return ['请重新按住并确认微信隐私提示，或用键盘听写。', 'privacy'];
  if (/auth|permission|麦克风|拒绝/i.test(detail))
    return ['请允许微信和小程序使用麦克风，然后再按住说话。', true];
  return ['微信未能录音，可以再试一次或用键盘听写。', 'keyboard'];
}

function createHold(api, now = Date.now) {
  let active, manager;
  function finish(g) {
    if (active !== g) return;
    active = null;
    const file = g.file;
    const brief = file?.duration > 0 && file.duration < minimumMs;
    if (g.discard || !file?.tempFilePath || brief) {
      if (file?.tempFilePath) removeClip(file.tempFilePath, api);
      g.owner.state('idle', g.short || (!g.discard && brief) ? '按住按钮再开口，讲完松手。' : '');
      return;
    }
    g.owner.ready(file.tempFilePath);
  }
  function stop(g) {
    if (!g.running || g.stopping) return;
    g.stopping = true;
    manager.stop();
  }
  function getManager() {
    if (manager) return manager;
    manager = api.getRecorderManager();
    manager.onStart(() => {
      const g = active;
      if (!g?.requested) return;
      g.running = true;
      if (!g.held) stop(g);
      else {
        api.vibrateShort?.({ type: 'light', fail() {} });
        g.owner.state(g.armed ? 'cancel' : 'recording');
      }
    });
    manager.onStop((file) => {
      const g = active;
      if (!g?.requested) return;
      g.running = false;
      g.file = file;
      if (!g.held) finish(g);
      else if (file?.duration >= 44000 || now() - g.began >= 44000) g.owner.state(g.armed ? 'cancel' : 'full');
      else {
        g.discard = true;
        finish(g);
        g.owner.state('idle', '录音被打断，请重新按住说话。');
      }
    });
    manager.onError((e) => {
      if (!active) return;
      const owner = active.owner;
      active = null;
      owner.state('idle', ...micError(e));
    });
    manager.onInterruptionBegin?.(() => { if (active) cancel(active.owner); });
    return manager;
  }
  async function start(owner, e) {
    const point = touch(e);
    if (!point || active) return;
    const g = { owner, id: point.identifier, y: point.clientY, began: now(), held: true, armed: false };
    active = g;
    owner.state('starting');
    try {
      const prompted = await microphone(api, () => active === g && g.held);
      if (active !== g) return;
      if (prompted || !g.held) {
        active = null;
        owner.state('idle', prompted ? '麦克风已就绪，再按住说话。' : '');
        return;
      }
      const recorder = getManager();
      g.requested = true;
      recorder.start({
        duration: 45000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000, format: 'mp3',
      });
    } catch (e) {
      if (active !== g) return;
      active = null;
      owner.state('idle', ...micError(e));
    }
  }
  function move(owner, e) {
    const g = active;
    if (!g?.held || g.owner !== owner) return;
    const point = touch(e, g.id);
    if (!point) return;
    const armed = g.y - point.clientY >= cancelDistance;
    if (armed === g.armed) return;
    g.armed = armed;
    owner.state(armed ? 'cancel' : g.file ? 'full' : g.running ? 'recording' : 'starting');
  }
  function release(g) {
    g.held = false;
    if (g.file) finish(g);
    else if (g.requested) {
      g.owner.state('finishing');
      stop(g); // If start is still pending, onStart stops it instead.
    } else {
      active = null;
      g.owner.state('idle', g.short ? '按住按钮再开口，讲完松手。' : '');
    }
  }
  function end(owner, e) {
    const g = active;
    if (!g?.held || g.owner !== owner) return;
    const point = touch(e, g.id, true);
    if (e?.changedTouches?.length && !point) return;
    if (point && Number.isFinite(point.clientY)) g.armed = g.y - point.clientY >= cancelDistance;
    g.short = !g.armed && now() - g.began < minimumMs;
    g.discard = g.armed || g.short;
    release(g);
  }
  function cancel(owner) {
    if (!active || active.owner !== owner) return;
    active.discard = true;
    release(active);
  }
  return { start, move, end, cancel };
}

module.exports = { createHold, sharedHold: () => shared || (shared = createHold(wx)), removeClip };
