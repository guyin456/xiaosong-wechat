import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeRequired, cliResponse, config, fingerprint } from '../scripts/cloud/cloudbase.mjs';
import { stage, verifyFiles } from '../scripts/cloud/build.mjs';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'xiaosong-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('deployment does not declare secrets or reconfigure server resources', () => {
  const target = config();
  assert.equal(target.envId, 'xiaosong-family-d2fr10wjd88d6be8');
  assert.deepEqual(target.functions, ['wealth','speech'].map(name => ({
    name, type:'Event', handler:'index.main', installDependency:false, ignore:[],
  })));
});

test('CLI rejects missing JSON and reads progress followed by structured data', () => {
  assert.equal(cliResponse('connection closed'),null);
  assert.equal(cliResponse('{"data":'),null);
  assert.deepEqual(cliResponse('[wealth] COS 上传\n{\n  "data": {"message":"Code updated"}\n}\n'),
    {data:{message:'Code updated'}});
});

test('an unknown cloud change stops a deployment, retries and unchanged code are safe', () => {
  assert.equal(changeRequired('a','a',undefined),false);
  assert.equal(changeRequired('a','b','a'),true);
  assert.equal(changeRequired('b','b','a'),false);
  assert.throws(() => changeRequired('a','b',undefined),/停止覆盖/);
  assert.throws(() => changeRequired('c','b','a'),/停止覆盖/);
});

test('source fingerprint ignores installed dependencies, tracks the lockfile and rejects links', t => {
  const dir = temp(t);
  writeFileSync(join(dir,'index.js'),'exports.main = () => {}');
  const before = fingerprint(dir);
  mkdirSync(join(dir,'node_modules'));
  writeFileSync(join(dir,'node_modules','.package-lock.json'),'generated');
  assert.equal(fingerprint(dir),before);
  writeFileSync(join(dir,'package-lock.json'),'locked');
  assert.notEqual(fingerprint(dir),before);
  symlinkSync('index.js',join(dir,'link.js'));
  assert.throws(() => fingerprint(dir),/链接/);
});

test('packaging blocks unintended files, unknown functions and incomplete native libraries', async t => {
  const root = temp(t), dir = join(root,'cloudfunctions','wealth');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'private.pem'),'not a key');
  await assert.rejects(stage(root,join(root,'output'),'wealth'),/未允许打包/);
  await assert.rejects(stage(root,join(root,'output'),'other'),/未知云函数/);
  await assert.rejects(verifyFiles(dir,'wealth'));
});
