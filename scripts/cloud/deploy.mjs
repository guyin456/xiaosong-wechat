import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { functions, stage, verifyFiles } from './build.mjs';
import { changeRequired, config, envId, fingerprint, list, probe, tcb } from './cloudbase.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const git = (...args) => execFileSync('git', args, {cwd:root,encoding:'utf8'}).trim();
const run = (cwd, file, args) => execFileSync(file, args, {cwd,stdio:'inherit'});
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const mode = process.argv[2];
const check = mode === '--check';
const directory = join(git('rev-parse', '--absolute-git-dir'), 'xiaosong-deploy', envId);
const stateFile = join(directory, 'verified.json');
const lock = join(directory,'lock');
const scratch = mkdtempSync(join(tmpdir(),'xiaosong-deploy-'));
const work = join(scratch, 'project');
const targets = join(scratch, 'functions');

function snapshot(head) {
  const tar = join(scratch, 'source.tar');
  run(root, 'git', ['archive','-o',tar,head]);
  mkdirSync(work);
  run(work, 'tar', ['-xf',tar]);
  if (read(join(work,'project.config.json')).appid !== 'wxe43555aa79fc9974' ||
      !readFileSync(join(work,'miniprogram/config.js'),'utf8').includes("'" + envId + "'"))
    throw new Error('小程序 AppID 或云环境不一致');
  run(work, process.execPath, ['scripts/prepare.mjs','--mini-only','--check']);
  const tests = readdirSync(join(work,'tests')).filter(x => x.endsWith('.test.mjs')).map(x => 'tests/' + x);
  if (!tests.length) throw new Error('没有找到测试');
  run(work, process.execPath, ['--test','--test-reporter=dot', ...tests]);
}

function assertCurrent(head) {
  if (git('branch','--show-current') !== 'main' || git('rev-parse','HEAD') !== head)
    throw new Error('部署仅限 main 当前提交，请核对分支后重试');
}

async function download(name, label) {
  const dest = join(scratch,label,name);
  tcb(scratch, 'code','download',name,dest);
  await verifyFiles(dest, name);
  return fingerprint(dest);
}

async function verifyUpdate(name, local) {
  for (let attempt = 0; attempt < 15; attempt++) {
    await delay(2000);
    const row = list(scratch)[name];
    if (/fail|error/i.test(row.Status)) throw new Error(name + ' 更新失败，请检查云函数状态');
    if (row.Status === 'Active') {
      const actual = await download(name,'after' + attempt);
      if (actual === local) return;
      if (attempt >= 2) throw new Error(name + ' 回读内容与部署包不一致，需核对');
    }
  }
  throw new Error(name + ' 更新仍在处理中，请稍后核对');
}

async function main() {
  if (!['--auto','--deploy','--check','--status'].includes(mode)) throw new Error('请选择部署命令');
  const head = git('rev-parse','HEAD');
  const state = existsSync(stateFile) ? read(stateFile) : {};
  const tree = Object.fromEntries(functions.map(name => [name,git('rev-parse',head + ':cloudfunctions/' + name)]));
  const pending = functions.filter(name => state[name]?.tree !== tree[name]);
  console.log('小松账本',envId,'提交',head.slice(0,9));
  writeFileSync(join(scratch,'cloudbaserc.json'), JSON.stringify(config()));
  if (mode === '--status') {
    const rows = list(scratch);
    for (const name of functions) console.log(name, rows[name].Status, rows[name].Runtime, rows[name].ModTime,
      pending.includes(name) ? '待核对' : '上次已验证 ' + state[name].head.slice(0,9));
    return;
  }
  if (!check) assertCurrent(head);
  const requested = process.argv.slice(3);
  if (requested.some(arg=>!functions.some(name=>arg==='--only='+name)))
    throw new Error('请选择 --only=wealth 或 --only=speech');
  const names = (mode === '--auto' ? pending : functions)
    .filter(name=>!requested.length || requested.includes('--only='+name));
  if (!names.length) return console.log('云函数无变动');
  snapshot(head);
  for (const name of names) {
    console.log('准备 Linux x64 部署包',name);
    await stage(work,targets,name);
  }
  if (check) return console.log('仅完成本地验证，没有连接腾讯云');
  const rows = list(scratch);
  const plan = [];
  for (const name of names) {
    if (rows[name].Status !== 'Active') throw new Error(name + ' 状态不是 Active，停止发布');
    const current = await download(name,'before');
    const local = fingerprint(join(targets,name));
    try {
      plan.push({name, local, changed: changeRequired(current, local, state[name]?.fingerprint)});
    } catch (e) {
      throw new Error(name + ' ' + e.message);
    }
  }
  for (const {name, local, changed} of plan) {
    assertCurrent(head);
    if (changed) {
      const backup = join(directory, name + '.previous.tgz');
      run(join(scratch,'before',name),'tar',['-czf',backup + '.tmp','.']);
      renameSync(backup + '.tmp',backup);
      console.log('只更新云函数代码',name);
      tcb(scratch,'code','update',name,'--deployMode','cos');
      await verifyUpdate(name,local);
    } else console.log(name,'云端代码已一致，跳过上传');
    probe(scratch,name);
    state[name] = { head, tree: tree[name], fingerprint: local, verifiedAt: new Date().toISOString() };
    writeFileSync(stateFile + '.tmp',JSON.stringify(state,null,2),{mode:0o600});
    renameSync(stateFile + '.tmp',stateFile);
    console.log(name,'代码和无身份调用检查通过');
  }
}

let locked = false;
try {
  mkdirSync(directory,{recursive:true,mode:0o700});
  if (!check && mode !== '--status') {
    try { mkdirSync(lock); } catch { throw new Error('部署锁已存在，请确认其他部署结束后再重试'); }
    locked = true;
  }
  await main();
} catch (error) {
  console.error('小松账本部署检查中止',error.message);
  process.exitCode = 1;
} finally {
  if (locked) rmSync(lock,{recursive:true,force:true});
  rmSync(scratch,{recursive:true,force:true});
}
