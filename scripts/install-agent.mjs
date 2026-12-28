import { cp, mkdir, writeFile, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
const source = fileURLToPath(new URL('..', import.meta.url));
const base = join(homedir(), 'Library', 'Application Support', '小松管钱'),
  runtime = join(base, 'runtime');
const label = 'cn.xiaosong.local-agent',
  domain = 'gui/' + process.getuid();
const server = join(runtime, 'local-agent', 'server.cjs');
const output = process.argv[3] && resolve(process.argv[3]);
if (process.platform !== 'darwin') throw new Error('本机后端安装脚本适用于 macOS。');
if (process.argv[2] === 'pair') {
  if (!output) throw new Error('请指定配对码 PNG 的保存位置。');
  await access(server);
  execFileSync(process.execPath, [server, 'pair', output], { stdio: 'inherit' });
} else {
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  await cp(join(source, 'local-agent'), join(runtime, 'local-agent'), { recursive: true });
  const vendor = join(runtime, 'miniprogram', 'lib', 'vendor');
  await mkdir(vendor, { recursive: true, mode: 0o700 });
  for (const name of ['nacl-fast-1.0.3.js', 'tweetnacl-LICENSE.txt'])
    await cp(join(source, 'miniprogram', 'lib', 'vendor', name), join(vendor, name));
  const plist = join(homedir(), 'Library', 'LaunchAgents', label + '.plist');
  const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  await mkdir(dirname(plist), { recursive: true });
  await writeFile(
    plist,
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>' +
      label +
      '</string><key>ProgramArguments</key><array><string>' +
      esc(process.execPath) +
      '</string><string>--use-env-proxy</string><string>' +
      esc(server) +
      '</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>20</integer></dict></plist>\n',
    { mode: 0o600 },
  );
  if (spawnSync('launchctl', ['print', domain + '/' + label], { stdio: 'ignore' }).status === 0)
    execFileSync('launchctl', ['kickstart', '-k', domain + '/' + label]);
  else execFileSync('launchctl', ['bootstrap', domain, plist]);
  console.log('小松管钱本机服务已安装。');
}
