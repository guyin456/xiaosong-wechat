const http = require('node:http'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { randomBytes } = require('node:crypto'),
  { execFileSync } = require('node:child_process');
const nacl = require('../miniprogram/lib/vendor/nacl-fast-1.0.3.js');
const { turn } = require('./model.cjs');
const { transcribe } = require('./speech.cjs');
const root =
  process.env.SQUIRREL_AGENT_HOME ||
  path.join(os.homedir(), 'Library/Application Support/小松管钱/agent-state');
const port = 18763,
  tickets = path.join(root, 'pairing.json'),
  clients = path.join(root, 'devices.json');
const privateIp = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip || '');
function address() {
  return Object.values(os.networkInterfaces())
    .flat()
    .find((a) => a.family === 'IPv4' && !a.internal && privateIp(a.address))?.address;
}
function save(file, obj) {
  const tmp = file + '.' + randomBytes(5).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function read(file, otherwise) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return otherwise;
    throw e;
  }
}
function seal(payload, key) {
  const n = randomBytes(24);
  return {
    n: n.toString('base64'),
    b: Buffer.from(
      nacl.secretbox(Buffer.from(JSON.stringify(payload)), n, Buffer.from(key, 'base64')),
    ).toString('base64'),
  };
}
function open(envelope, key) {
  if (typeof envelope.n !== 'string' || typeof envelope.b !== 'string') throw new Error('auth');
  const n = Buffer.from(envelope.n, 'base64');
  if (n.length !== 24) throw new Error('auth');
  const decrypted = nacl.secretbox.open(Buffer.from(envelope.b, 'base64'), n, Buffer.from(key, 'base64'));
  if (!decrypted) throw new Error('auth');
  return JSON.parse(Buffer.from(decrypted).toString('utf8'));
}
const ack = (res, status, payload) => {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
};
async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 4500000) throw new Error('size');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function createServer(key) {
  const seen = new Map(),
    quotas = new Map();
  let active = 0;
  return http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !['/v1/pair', '/v1/turn', '/v1/dictate', '/v1/voice'].includes(req.url)) {
      ack(res, 404, {});
      return;
    }
    if ((req.headers['content-type'] || '').split(';')[0].trim() !== 'application/json') {
      ack(res, 415, {});
      return;
    }
    let envelope, secret, request;
    const pairing = req.url === '/v1/pair';
    try {
      envelope = await body(req);
      const ticket = pairing ? read(tickets, null) : null;
      if (pairing && (!ticket || ticket.id !== envelope.id || ticket.expires < Date.now())) {
        ack(res, 410, {});
        return;
      }
      secret = pairing ? ticket.key : read(clients, {})[envelope.id]?.key;
      if (!secret) throw new Error('auth');
      request = open(envelope, secret);
      if (
        request.path !== req.url ||
        !Number.isFinite(request.time) ||
        Math.abs(Date.now() - request.time) > 300000
      )
        throw new Error('auth');
      const tag = envelope.id + '-' + envelope.n;
      for (const [id, until] of seen) if (until < Date.now()) seen.delete(id);
      if (pairing) {
        if (ticket.nonce === envelope.n && ticket.answer) {
          ack(res, 200, ticket.answer);
          return;
        }
        if (ticket.nonce) {
          ack(res, 410, {});
          return;
        }
        const id = randomBytes(12).toString('hex'),
          k = randomBytes(32).toString('base64');
        const list = read(clients, {});
        list[id] = { key: k };
        save(clients, list);
        const answer = seal({ request: envelope.n, value: { id, key: k } }, secret);
        save(tickets, { ...ticket, nonce: envelope.n, answer });
        ack(res, 200, answer);
        return;
      }
      if (seen.has(tag)) throw new Error('auth');
      seen.set(tag, Date.now() + 300000);
    } catch (e) {
      ack(res, e.message === 'size' ? 413 : 401, {});
      return;
    }
    const now = Date.now(),
      hits = (quotas.get(envelope.id) || []).filter((t) => now - t < 60000);
    if (active >= 3 || hits.length >= 30) {
      ack(res, 200, seal({ request: envelope.n, error: '连续请求较多，请稍后再发送。' }, secret));
      return;
    }
    quotas.set(envelope.id, [...hits, now]);
    active++;
    try {
      const value = req.url === '/v1/turn' ? await turn(request.body, key) : await transcribe(request.body);
      ack(res, 200, seal({ request: envelope.n, value }, secret));
    } catch (e) {
      ack(
        res,
        200,
        seal({ request: envelope.n, error: e.status ? e.message : '本机服务暂时未能完成请求。' }, secret),
      );
    } finally {
      active--;
    }
  });
}
function issuePair(out) {
  const host = address();
  if (!host) throw new Error('Mac 还没有局域网地址。');
  const id = randomBytes(12).toString('hex'),
    key = randomBytes(32).toString('base64');
  const ticket = { id, key, expires: Date.now() + 24 * 3600000 };
  save(tickets, ticket);
  const link =
    'xiaosong:pair:' + Buffer.from(JSON.stringify({ v: 1, host, port, id, key })).toString('base64');
  execFileSync('/usr/bin/swift', [path.join(__dirname, 'pair.swift'), out], {
    input: link,
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  fs.chmodSync(out, 0o600);
  console.log('配对码已生成，24 小时内可首次使用。');
}
if (require.main === module) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (process.argv[2] === 'pair') issuePair(path.resolve(process.argv[3]));
  else {
    const key = execFileSync(
      '/usr/bin/security',
      ['find-generic-password', '-w', '-s', 'cn.xiaosong.agent.deepseek', '-a', 'local-agent'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    const host = address();
    if (!host) throw new Error('等待局域网连接。');
    const server = createServer(key);
    server.requestTimeout = 65000;
    server.headersTimeout = 10000;
    server.listen(port, host);
    // Relaunch on a new interface instead of keeping a stale listening address.
    setInterval(() => {
      if (address() !== host) process.exit(1);
    }, 30000).unref();
  }
}
module.exports = { createServer, seal, open, address, port };
