const crypto = require('node:crypto');
const token = () => crypto.randomBytes(16).toString('hex');
const dayOf = t => new Date(t + 8 * 3600000).toISOString().slice(0, 10);
const dayMs = 86400000;
function identity(db, scope, env, AppError) {
  const id = 'u-' + scope;
  const archive = 'ha-' + scope, member = 'hm-' + scope;
  const assert = (ok, text, code = 'AUTH') => { if (!ok) throw new AppError(text, code); };
  const admin = user => !!user?.uid && user.uid === env.ADMIN_USER_ID;
  function check(user, actor) {
    assert(!user?.closing, '账号正在注销，请在隐私中心继续。', 'CLOSING');
    assert(!user?.closed, '原账号已注销，请重新连接以创建新账本。', 'CLOSED');
    if (actor)
      assert(actor && actor === user?.uid, '账号已切换，请重新连接。');
  }
  async function guard(tx, actor, personal = false) {
    const user = await tx.get(id);
    check(user, actor);
    if (personal && user?.requireActor) assert(actor === user.uid, '请重新连接微信私有账本。');
  }
  function addLog(user, action) {
    user.log = [{ action, time: Date.now() }, ...(user.log || [])].slice(0, 24);
  }
  async function touch(action, event = {}) {
    if (action === 'session' && !event.enroll) {
      const user = await db.get(id);
      if (user && !user.closed && !user.closing && user.day === dayOf(Date.now())) {
        check(user, event.actor);
        return user.uid;
      }
    }
    return db.transaction(async tx => {
      const now = Date.now(), today = dayOf(now);
      let user = await tx.get(id);
      const reopen = user?.closed && event.enroll === true && action === 'session';
      if (!reopen) check(user, event.actor);
      const fresh = !user || reopen;
      if (fresh) user = { uid: token(), created: now, requireActor: !!reopen };
      if (user.day !== today) {
        const key = 'stats-' + today;
        const stats = await tx.get(key) || { active: 0, joined: 0, d1: 0, d7: 0 };
        stats.active++;
        if (fresh) stats.joined++;
        if (dayOf(user.created + dayMs) === today) stats.d1++;
        if (dayOf(user.created + 7 * dayMs) === today) stats.d7++;
        await tx.put(key, stats);
        user.day = today;
      }
      user.last = now;
      addLog(user, action);
      await tx.put(id, user);
      return user.uid;
    });
  }
  async function allowedToClose(tx) {
    assert(!(await tx.get(member))?.id, '请先到家庭账本停止共享，备份并删除自己的归档。', 'FAMILY');
    assert(!(await tx.get(archive))?.id, '请先在家庭账本的「上次归档」里删除自己的归档。另一半的归档不受影响。', 'ARCHIVE');
  }
  async function privacyInfo(event = {}) {
    const [user, link, last] = await Promise.all([db.get(id), db.get(member), db.get(archive)]);
    if (event.actor && user && !user.closed) assert(user.uid === event.actor, '账号已切换。');
    return { state: user?.closing ? 'closing' : user?.closed ? 'closed' : user ? 'active' : 'none',
      uid: user?.uid || '', created: user?.created, last: user?.last, log: user?.log || [],
      family: !!link?.id, archives: last?.id ? 1 + (last.older?.length || 0) : 0,
      encrypted: db.encrypted, admin: admin(user) && !user.closing };
  }
  async function beginClose(event = {}) {
    return db.transaction(async tx => {
      const user = await tx.get(id);
      assert(user?.uid && !user.closed && event.actor === user.uid, '请重新确认当前账号。');
      await allowedToClose(tx);
      const code = token();
      user.confirmation = { code, until: Date.now() + 300000 };
      await tx.put(id, user);
      return { code };
    });
  }
  async function closeAccount(event = {}) {
    // Each batch rechecks the identity and ticket inside the transaction.
    // Once closing begins, normal writes are blocked until explicit re-enrollment.
    const verify = user => {
      assert(user?.uid && event.actor === user.uid && user.confirmation?.until > Date.now() &&
        event.code === user.confirmation.code, '确认已失效，请回到隐私中心重新确认。');
    };
    await db.transaction(async tx => {
      const user = await tx.get(id);
      verify(user);
      if (!user.closing) {
        await allowedToClose(tx);
        user.closing = true;
        await tx.put(id, user);
      }
    });
    const docs = db.keys ? await db.keys(scope + '-', 24) : await db.range(scope + '-', '', 24);
    return db.transaction(async tx => {
      const user = await tx.get(id);
      verify(user);
      assert(user.closing, '注销状态已变更。');
      for (const row of docs) assert(row._id.startsWith(scope + '-'), '账号空间错误。');
      const link = docs.length < 24 && await tx.get(member);
      for (const row of docs) await tx.remove(row._id);
      if (docs.length === 24) return { done: false };
      if (link) await tx.remove(member);
      await tx.put(id, { closed: true });
      return { done: true };
    });
  }
  async function dashboard(event = {}) {
    const user = await db.get(id);
    check(user, event.actor);
    assert(admin(user), '此账号没有统计权限。');
    await touch('dashboard', event);
    const now = Date.now();
    return Promise.all(Array.from({ length: 14 }, async (_, i) => {
      const day = dayOf(now - i * dayMs);
      const row = await db.get('stats-' + day);
      return { day, active: row?.active || 0, joined: row?.joined || 0, d1: row?.d1 || 0, d7: row?.d7 || 0 };
    }));
  }
  async function encryptHistory(event = {}) {
    const cursor = event.cursor || '';
    assert(!cursor || /^[0-9a-f]{32}$/.test(cursor), '无效的进度。');
    assert(db.encrypted, '云端尚未配置账本密钥。');
    if (!cursor) await touch('encryptHistory', event);
    const prefix = scope + '-b-';
    const list = await db.range(prefix, cursor, 13);
    const ids = list.slice(0, 12).map(r => r._id);
    if (!cursor) ids.push(scope + '-plan', scope + '-journal', archive, member);
    const count = await db.upgrade(ids, tx => guard(tx, event.actor));
    return { count, next: list.length > 12 ? list[11]._id.slice(prefix.length) : '' };
  }
  return { guard, touch, public: { privacyInfo, beginClose, closeAccount, encryptHistory, dashboard } };
}
module.exports = { identity };
