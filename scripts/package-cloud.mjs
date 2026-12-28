import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const run = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
run(project, process.execPath, ['scripts/prepare.mjs', '--mini-only', '--check']);
const output = await mkdtemp(join(tmpdir(), 'xiaosong-bundles-'));
for (const name of ['wealth', 'speech']) {
  const work = join(output, name);
  try {
    await cp(join(project, 'cloudfunctions', name), work, {
      recursive: true,
      filter: (path) => !['node_modules', '.git', '.DS_Store'].includes(basename(path)) &&
        !/^(?:\.env|\.npmrc)|\.(?:key|pem|zip)$/i.test(basename(path)),
    });
    run(work, 'npm', ['ci', '--os=linux', '--cpu=x64', '--libc=glibc', '--omit=dev',
      '--ignore-scripts', '--no-audit', '--no-fund']);
    const archive = join(output, name + '.zip');
    run(work, 'zip', ['-q', '-r', archive, '.', '-x', 'node_modules/@napi-rs/canvas-linux-x64-musl/*', '*/.*']);
    run(work, 'unzip', ['-tq', archive]);
    console.log(archive);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
