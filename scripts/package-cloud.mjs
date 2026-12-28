import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { functions, stage } from './cloud/build.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const run = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
run(project, process.execPath, ['scripts/prepare.mjs', '--mini-only', '--check']);
const output = await mkdtemp(join(tmpdir(), 'xiaosong-bundles-'));
for (const name of functions) {
  try {
    const work = await stage(project, output, name);
    const archive = join(output, name + '.zip');
    run(work, 'zip', ['-q', '-r', archive, '.', '-x', '*/.*']);
    run(work, 'unzip', ['-tq', archive]);
    console.log(archive);
  } finally {
    await rm(join(output, name), { recursive: true, force: true });
  }
}
