const cloud = require('wx-server-sdk');
const { service, AppError } = require('./service');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
// A new bill is normally absent during deduplication. Avoid an SDK error
// and stack trace for every first-time import.
const db = cloud.database({ throwOnNotFound: false });
const collectionName = 'squirrel_private';
function collectionFor(id) {
  if (/^(?:u-|audit-|stats-|close-|pending-)/.test(id)) return 'squirrel_identity';
  if (/^h[px]-/.test(id)) return 'squirrel_family';
  return collectionName;
}
function storage() {
  function adapter(handle) {
    const rows = (id) => handle.collection(collectionFor(id));
    return {
      async get(id) {
        try {
          return (await rows(id).doc(id).get()).data || null;
        } catch (e) {
          if (
            /document(?: with (?:id|_id) [^\n.]+)? (?:does not exist|not exist|not found)|document\.get:fail.*document.*(?:not exist|not found)|文档不存在/i.test(
              e.message || '',
            )
          )
            return null;
          throw e;
        }
      },
      async put(id, doc) {
        const { _id, ...data } = doc;
        await rows(id).doc(id).set({ data });
      },
      async remove(id) {
        await rows(id).doc(id).remove();
      },
    };
  }
  return {
    ...adapter(db),
    production: true,
    transaction: (work) => db.runTransaction((tx) => work(adapter(tx))),
    async countBills(prefix) {
      const result = await db.collection(collectionName)
        .where({ _id: db.command.gt(prefix).and(db.command.lt(prefix + '~')) }).count();
      return result.total;
    },
    async keys(prefix, limit) {
      return (await db.collection(collectionFor(prefix))
        .where({ _id: db.command.gt(prefix).and(db.command.lt(prefix + '~')) })
        .field({ _id: true }).orderBy('_id', 'asc').limit(limit).get()).data;
    },
    async range(prefix, cursor, limit) {
      const lower = prefix + cursor;
      return (
        await db
          .collection(collectionFor(prefix))
          .where({ _id: db.command.gt(lower).and(db.command.lt(prefix + '~')) })
          .orderBy('_id', 'asc')
          .limit(limit)
          .get()
      ).data;
    },
    async expired(limit) {
      return (
        await db
          .collection(collectionName)
          .where({ expiresAt: db.command.lt(Date.now()) })
          .limit(limit)
          .get()
      ).data;
    },
  };
}
exports.main = async (event) => {
  try {
    const wxUser = cloud.getWXContext();
    const actions = service(storage(), wxUser.APPID, wxUser.OPENID, process.env, event?.actor, event?.action);
    if (typeof event?.action !== 'string' || !Object.prototype.hasOwnProperty.call(actions, event.action))
      throw new AppError('不支持此操作。');
    return { ok: true, data: await actions[event.action](event) };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, code: e.code, error: e.message };
    const text = String(e?.message || e?.errMsg || '');
    if (/transaction is busy/i.test(text))
      return { ok: false, code: 'BUSY', error: '云账本正在处理其他操作，请稍后重试。' };
    if (/collection.*(not exist|not found)|集合不存在/i.test(text))
      return {
        ok: false,
        code: 'DATABASE',
        error: '微信云数据库尚未初始化，请检查私有集合配置。',
      };
    return { ok: false, code: 'FAILED', error: '云账本暂时无法完成这次操作。请检查连接后重试。' };
  }
};
