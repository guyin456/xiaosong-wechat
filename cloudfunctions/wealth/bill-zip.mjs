import zip from './vendor/zip-2.25.1.min.js';

const { ZipReader, Uint8ArrayReader, ERR_INVALID_PASSWORD, ERR_ENCRYPTED } = zip;
const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_ENTRIES = 100;

async function decompress(entry, password) {
  const data = new Uint8Array(entry.uncompressedSize);
  let offset = 0;
  const destination = new WritableStream({
    write(chunk) {
      if (offset + chunk.length > data.length) throw new Error('压缩包里的账单大小有误。');
      data.set(chunk, offset);
      offset += chunk.length;
    },
  });
  await entry.getData(destination, { password, checkSignature: true, useWebWorkers: false, useCompressionStream: false });
  if (offset !== data.length) throw new Error('压缩包里的账单不完整。');
  return data;
}

export async function parseBillZip(name, bytes, parseFile, askPassword) {
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  try {
    const files = [];
    let count = 0;
    let size = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > MAX_ENTRIES) throw new Error('压缩包里的文件过多。');
      if (entry.directory || /^__MACOSX\//.test(entry.filename) || !/\.(csv|tsv|xlsx|xls|pdf)$/i.test(entry.filename)) continue;
      size += entry.uncompressedSize;
      if (!Number.isSafeInteger(size) || size > MAX_ARCHIVE_BYTES) throw new Error('解压后的账单超过 25 MB，请分段导出。');
      files.push(entry);
    }
    if (!files.length) throw new Error('压缩包里没有识别到支持的账单文件。');

    const combined = { entries: [], skipped: 0 };
    let password;
    for (const entry of files) {
      let data;
      let wrongPassword = false;
      do {
        if (entry.encrypted && !password) {
          password = await askPassword(name, wrongPassword);
          if (password === null) throw new Error('已取消打开压缩包。');
        }
        try { data = await decompress(entry, password); }
        catch (error) {
          if (entry.encrypted && [ERR_INVALID_PASSWORD, ERR_ENCRYPTED].includes(error.message)) {
            password = undefined;
            wrongPassword = true;
          } else throw new Error('无法解压这个账单文件。请重新下载或在手机上解压后再选择。');
        }
      } while (!data);
      const scanned = await parseFile(`${name}/${entry.filename}`, data);
      for (const item of scanned.entries) combined.entries.push(item);
      combined.skipped += scanned.skipped;
    }
    return combined;
  } finally {
    await reader.close();
  }
}
