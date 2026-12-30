const crypto = require('node:crypto');

// Keep public routing metadata separate from authenticated document contents.
// Attachment chunks are already sealed with a different key per import.
function sensitive(id) {
  return /^(?:[0-9a-f]{32}-(?:plan$|journal$|j-|bill-updates$|b-)|h[amifpx]-|u-|audit-|pending-|close-)/.test(id);
}
function vault(raw, env) {
  const encoded = env.LEDGER_ENCRYPTION_KEY;
  if ((raw.production || encoded) && !/^[0-9a-f]{64}$/i.test(encoded || ''))
    throw new Error('Ledger key unavailable');
  const key = encoded && Buffer.from(encoded, 'hex');
  function seal(id, doc) {
    if (!key || !sensitive(id)) return doc;
    const { _id, ...value } = doc;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from('squirrel:v1:' + id));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return { vault: 1, data: Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64') };
  }
  function open(id, row) {
    if (!row || !sensitive(id) || row.vault == null) return row;
    if (!key || row.vault !== 1 || typeof row.data !== 'string') throw new Error('Ledger key mismatch');
    const bytes = Buffer.from(row.data, 'base64');
    const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from('squirrel:v1:' + id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
  }
  const wrap = (db) => ({
    ...db,
    get: async (id) => open(id, await db.get(id)),
    put: (id, row) => db.put(id, seal(id, row)),
  });
  return {
    ...wrap(raw), encrypted: !!key,
    transaction: (work) => raw.transaction((tx) => work(wrap(tx))),
    async range(prefix, cursor, limit) {
      return (await raw.range(prefix, cursor, limit)).map((row) =>
        row._id ? { ...open(row._id, row), _id: row._id } : row);
    },
    // Always reread in the write transaction so a concurrent correction cannot be lost.
    async upgrade(ids, before) {
      if (!key) throw new Error('Missing ledger key');
      return raw.transaction(async (tx) => {
        await before(wrap(tx));
        const rows = [];
        for (const id of ids) rows.push([id, await tx.get(id)]);
        let changed = 0;
        for (const [id, row] of rows) {
          if (!row || !sensitive(id)) continue;
          if (row.vault != null) { open(id, row); continue; }
          await tx.put(id, seal(id, row));
          changed++;
        }
        return changed;
      });
    },
  };
}
module.exports = { vault };
