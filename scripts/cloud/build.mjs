import { execFileSync } from 'node:child_process';
import { cp, lstat, rm, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

export const functions = ['wealth', 'speech'];
export const native = {
  wealth: ['@napi-rs/canvas-linux-x64-gnu/skia.linux-x64-gnu.node'],
  speech: ['sherpa-onnx-linux-x64/sherpa-onnx.node', 'sherpa-onnx-linux-x64/libonnxruntime.so',
    'sherpa-onnx-linux-x64/libsherpa-onnx-c-api.so'],
};

export async function verifyFiles(dir, name) {
  const files = ['index.js', 'node_modules/wx-server-sdk/package.json',
    ...native[name].map(p => 'node_modules/' + p),
    ...(name === 'speech' ? ['tokens.txt', 'model.int8.onnx'] : ['vault.js', 'vendor/pdf.worker.min.mjs'])];
  for (const file of files) {
    const info = await stat(join(dir, file));
    if (!info.isFile() || !info.size) throw new Error(name + ' 文件异常 ' + file);
  }
}

export async function stage(root, output, name) {
  if (!functions.includes(name)) throw new Error('未知云函数');
  const source = join(root, 'cloudfunctions', name);
  const dir = join(output, name);
  await cp(source, dir, {
    recursive: true,
    async filter(file) {
      const path = relative(source, file).split(sep).join('/');
      if (path.split('/').some(p => p.startsWith('.') || p === 'node_modules')) return false;
      const info = await lstat(file);
      if (info.isDirectory()) return true;
      if (!info.isFile() || !/^(?:[\w./-]+\.(?:[cm]?js)|(?:package(?:-lock)?|config)\.json|vendor\/[\w-]+-LICENSE\.txt|model\.int8\.onnx|tokens\.txt)$/.test(path))
        throw new Error('未允许打包的文件 ' + name + '/' + path);
      return true;
    },
  });
  execFileSync('npm', ['ci', '--os=linux', '--cpu=x64', '--libc=glibc', '--omit=dev',
    '--include=optional', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: dir, stdio: 'inherit', timeout: 180000 });
  for (const path of ['@napi-rs/canvas-linux-x64-musl', '.bin', '.package-lock.json']) {
    await rm(join(dir, 'node_modules', path), { recursive: true, force: true });
  }
  await verifyFiles(dir, name);
  return dir;
}
