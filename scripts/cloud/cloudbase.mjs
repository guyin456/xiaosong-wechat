import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { functions } from './build.mjs';

export const envId = 'xiaosong-family-d2fr10wjd88d6be8';
const cli = fileURLToPath(new URL('./node_modules/@cloudbase/cli/bin/tcb', import.meta.url));

// CLI 3.11 can prepend an upload progress line even in JSON mode.
export function cliResponse(stdout = '') {
  const start = stdout?.search(/^\{/m);
  if (start >= 0) {
    try { return JSON.parse(stdout.slice(start)); } catch {}
  }
  return null;
}

export function changeRequired(current, local, last) {
  if (current === local) return false;
  if (current === last) return true;
  throw new Error('云端代码与本地和上次记录均不符，停止覆盖，请先核对差异');
}

// Read CLI responses in memory. Even errors and "detail" may contain credentials.
export function tcb(cwd, ...args) {
  const result = spawnSync(process.execPath, [cli, 'fn', ...args, '-e', envId, '--json', '--yes'], {
    cwd, encoding: 'utf8', timeout: 240000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore','pipe','pipe'],
    env: { ...process.env, CI: 'true', TCB_NO_BROWSER: 'true', NO_COLOR: '1' },
  });
  const json = cliResponse(result.stdout);
  if (result.status !== 0 || !json?.data || json.error) {
    const code = json?.error?.code || result.error?.code || 'CLI_ERROR';
    if (code === 'AUTH_FAILED' || /登录|please log in|not logged in/i.test(json?.error?.message || ''))
      throw new Error('CloudBase 登录失效，请运行 npm run cloud:login 后再运行 npm run deploy');
    throw new Error('CloudBase ' + args[0] + ' 失败 (' + String(code).replace(/[^\w.-]/g, '').slice(0,60) + ')');
  }
  return json.data;
}

export function config() {
  return {
    envId, functionRoot: 'functions',
    functions: functions.map(name => ({ name, type: 'Event', handler: 'index.main', installDependency: false, ignore: [] })),
  };
}

export function list(cwd) {
  const rows = tcb(cwd, 'list', '--limit', '100').Functions;
  return Object.fromEntries(functions.map(name => {
    const row = rows?.find(f => f.FunctionName === name);
    if (!row || (row.Namespace && row.Namespace !== envId) || row.Type && row.Type !== 'Event')
      throw new Error('环境或函数不匹配，已停止 ' + name);
    return [name, row];
  }));
}

// Hash the application sources and locked packages. Ignore generated metadata in node_modules.
export function fingerprint(dir) {
  const hash = createHash('sha256');
  function walk(path) {
    const entries = readdirSync(join(dir, path), { withFileTypes: true });
    for (const file of entries.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (file.name === '.DS_Store' || (!path && file.name === 'node_modules')) continue;
      const relative = join(path, file.name);
      if (file.isDirectory()) walk(relative);
      else if (file.isFile()) {
        hash.update(relative + '\0');
        hash.update(createHash('sha256').update(readFileSync(join(dir, relative))).digest());
      } else throw new Error('函数包中存在链接或特殊文件');
    }
  }
  walk('');
  return hash.digest('hex');
}

export function probe(cwd, name) {
  // No WeChat identity is provided. The expected reply rejects the request before accessing a ledger.
  const res = tcb(cwd, 'invoke', name, '-d', '{}');
  let reply;
  try { reply = JSON.parse(res.RetMsg); } catch {}
  if (res.InvokeResult !== 0 || reply?.ok !== false ||
      (name === 'wealth' ? reply.code !== 'AUTH' : reply.error !== '请在小松管钱中使用。'))
    throw new Error(name + ' 未通过无身份调用检查，需核对云端运行状态');
}
