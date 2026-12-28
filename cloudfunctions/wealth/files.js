const crypto = require('node:crypto');
const SIZE = 180 * 1024,
  MAX = 12 * 1024 * 1024,
  BATCH = 40;
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
function encrypt(token, id, bytes, expiresAt) {
  const iv = crypto.randomBytes(12),
    cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(token, 'hex'), iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return {
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    body: body.toString('base64'),
    expiresAt,
  };
}
function decrypt(token, id, part) {
  const cipher = crypto.createDecipheriv(
    'aes-256-gcm',
    Buffer.from(token, 'hex'),
    Buffer.from(part.iv, 'hex'),
  );
  cipher.setAuthTag(Buffer.from(part.tag, 'hex'));
  cipher.setAAD(Buffer.from(id));
  return Buffer.concat([cipher.update(Buffer.from(part.body, 'base64')), cipher.final()]);
}
function fileActions(db, scope, importBills, budget, ErrorType) {
  const base = (token) => scope + '-f-' + hash(token);
  async function ticket(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw new ErrorType('附件会话无效。');
    const key = base(token),
      meta = await db.get(key);
    if (!meta || meta.expiresAt <= Date.now()) throw new ErrorType('附件会话已过期，请重新选择文件。');
    return { key, meta };
  }
  async function cleanup(key, meta) {
    const ids = Array.from({ length: meta.count }, (_, i) => key + '-' + i).concat(
      Array.from({ length: meta.batches || 0 }, (_, i) => key + '-parsed-' + i),
    );
    for (let i = 0; i < ids.length; i += 10)
      await Promise.all(ids.slice(i, i + 10).map((id) => db.remove(id)));
    await db.remove(key);
  }
  return {
    async fileStart(e) {
      if (!Number.isSafeInteger(e.size) || e.size < 1 || e.size > MAX)
        throw new ErrorType('单份文件上限 12 MB。');
      if (!(await budget('files', 80))) throw new ErrorType('今天已处理多份附件，请稍后重试。');
      if (db.expired) {
        const expired = await db.expired(40);
        await Promise.all(expired.filter((r) => r.expiresAt).map((r) => db.remove(r._id)));
      }
      const token = crypto.randomBytes(32).toString('hex');
      await db.put(base(token), {
        count: Math.ceil(e.size / SIZE),
        size: e.size,
        expiresAt: Date.now() + 30 * 60 * 1000,
      });
      return { token, chunkSize: SIZE };
    },
    async filePart(e) {
      const { key, meta } = await ticket(e.ticket);
      if (
        !Number.isInteger(e.index) ||
        e.index < 0 ||
        e.index >= meta.count ||
        typeof e.bytes !== 'string' ||
        e.bytes.length > (SIZE * 4) / 3 + 4
      )
        throw new ErrorType('无效的附件分片。');
      const bytes = Buffer.from(e.bytes, 'base64');
      if (bytes.length !== Math.min(SIZE, meta.size - e.index * SIZE))
        throw new ErrorType('附件分片不完整。');
      const id = key + '-' + e.index;
      await db.put(id, encrypt(e.ticket, id, bytes, meta.expiresAt));
      return {};
    },
    async fileFinish(e) {
      const { key, meta } = await ticket(e.ticket);
      if (meta.batches) return { batches: meta.batches, skipped: meta.skipped };
      const data = Buffer.alloc(meta.size);
      for (let i = 0; i < meta.count; i++) {
        const part = await db.get(key + '-' + i);
        if (!part) throw new ErrorType('附件尚未传完。');
        decrypt(e.ticket, key + '-' + i, part).copy(data, i * SIZE);
      }
      const name = String(e.name || '').slice(-180),
        password = typeof e.password === 'string' ? e.password.slice(0, 256) : '';
      let result;
      try {
        result = await require('./parse').parseFile(name, new Uint8Array(data), password);
      } catch (err) {
        if (err.code === 'PASSWORD') return { passwordRequired: true };
        throw new ErrorType(err.message.slice(0, 170));
      }
      if (!result.entries.length) throw new ErrorType('没有找到可导入的流水。');
      const batches = Math.ceil(result.entries.length / BATCH);
      for (let offset = 0; offset < batches; offset += 8) {
        const writes = [];
        for (let i = offset; i < Math.min(offset + 8, batches); i++) {
          const id = key + '-parsed-' + i,
            raw = Buffer.from(JSON.stringify(result.entries.slice(i * BATCH, (i + 1) * BATCH)));
          writes.push(db.put(id, encrypt(e.ticket, id, raw, meta.expiresAt)));
        }
        await Promise.all(writes);
      }
      await db.put(key, { ...meta, batches, skipped: result.skipped });
      return { batches, skipped: result.skipped };
    },
    async fileBatch(e) {
      const { key, meta } = await ticket(e.ticket);
      if (!Number.isInteger(e.index) || e.index < 0 || !meta.batches || e.index >= meta.batches)
        throw new ErrorType('请重新读取附件。');
      const id = key + '-parsed-' + e.index,
        part = await db.get(id);
      if (!part) throw new ErrorType('附件已过期，请重新导入。');
      const { added, duplicates, modelCount, modelUnavailable, pendingKeys } = await importBills(
        JSON.parse(decrypt(e.ticket, id, part).toString('utf8')),
      );
      return { added, duplicates, modelCount, modelUnavailable, pendingKeys };
    },
    async fileDelete(e) {
      if (typeof e.ticket !== 'string' || !/^[0-9a-f]{64}$/.test(e.ticket)) return {};
      const key = base(e.ticket),
        meta = await db.get(key);
      if (meta) await cleanup(key, meta);
      return {};
    },
  };
}
module.exports = { fileActions };
