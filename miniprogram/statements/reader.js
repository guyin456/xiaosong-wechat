const { CashBills: bills } = require('../lib/engine');
const qing = require('./qing');
function redirectQing() {
  throw Object.assign(new Error('这是记账明细，请到「账本设置 → 账单导入」预览后导入。'), { code:'QING' });
}
function workbook(bytes, name) {
  const XLSX = require('./vendor/xlsx-0.20.3.min');
  const book = XLSX.read(bytes, { type: 'array', dense: true, raw: true, cellDates: false });
  const entries = [];
  let skipped = 0,
    found = false;
  for (const tab of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(book.Sheets[tab], {
      header: 1,
      raw: true,
      defval: '',
      blankrows: false,
    });
    if (qing.looksLike(rows)) redirectQing();
    let parsed;
    try {
      parsed = bills.parseRows(rows, {
        name,
        source: 'auto',
        date1904: !!(book.Workbook && book.Workbook.WBProps && book.Workbook.WBProps.date1904),
      });
    } catch {
      continue;
    }
    found = true;
    entries.push(...parsed.entries);
    skipped += parsed.skipped;
  }
  if (!found) throw new Error('未识别到账单表格，请选择原始对账文件。');
  return { entries, skipped };
}
async function parseBytes(name, bytes) {
  if (qing.hasName(name)) redirectQing();
  if (/\.pdf$/i.test(name)) return require('./cmb-pdf').parseBank(bytes, name);
  if (/\.(csv|tsv)$/i.test(name)) {
    const raw = qing.decode(bytes);
    const intro = raw.slice(0,8192);
    if (qing.hasName(intro.split(/\r?\n/,1)[0]) ||
        (/(?:[一二]级分类|账本|子分类)/.test(intro) &&
         qing.looksLike(intro.split(/\r?\n/,70).map(row => row.replace(/"/g,'').split(/[,\t;]/))))) redirectQing();
    return bills.parseText(raw, { name, source: 'auto' });
  }
  if (/\.xlsx?$/i.test(name)) return workbook(bytes, name);
  throw new Error('请选择微信、支付宝或银行卡的 CSV、Excel、招行文字 PDF 或 ZIP 账单。');
}
async function parse(file, read) {
  if (/\.json$/i.test(file.name)) {
    let restored;
    try {
      restored = require('../lib/plan').backup(JSON.parse(await read(file.path, 'utf8')));
    } catch {
      throw new Error('请选择小松记账导出的 JSON 备份。');
    }
    if (!restored.entries.length && !restored.journal?.rows.length) throw new Error('这份备份没有流水。恢复资金规划请到「账本设置 → 账单导入」。');
    return { entries: restored.entries, journal: restored.journal, skipped: 0 };
  }
  const bytes = new Uint8Array(await read(file.path));
  if (!/\.zip$/i.test(file.name)) return parseBytes(file.name, bytes);
  const { unzipSync } = require('./vendor/fflate-0.8.2');
  let total = 0,
    count = 0,
    members,
    limitError;
  try {
    members = unzipSync(bytes, {
      filter(entry) {
        if (++count > 100) {
          limitError = '压缩包内文件超过 100 项，请分开导入。';
          throw new Error(limitError);
        }
        if (entry.name.startsWith('__MACOSX/') || !/\.(csv|tsv|xlsx|xls|pdf)$/i.test(entry.name))
          return false;
        total += entry.originalSize;
        if (total > 25 * 1024 * 1024) {
          limitError = '解压后超过 25 MB，请分开导入。';
          throw new Error(limitError);
        }
        return true;
      },
    });
  } catch {
    throw new Error(
      limitError || '这个 ZIP 无法在手机直接打开。请先用导出时收到的密码解压，再选里面的账单。',
    );
  }
  const result = { entries: [], skipped: 0 };
  for (const path of Object.keys(members)) {
    const part = await parseBytes(path, members[path]);
    for (const e of part.entries) result.entries.push(e);
    result.skipped += part.skipped;
  }
  if (!result.entries.length) throw new Error('压缩包中没有读到支持的账单。');
  return result;
}
module.exports = { parse, workbook };
