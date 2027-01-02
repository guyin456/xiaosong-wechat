const { CashBills: bills } = require('./engine');
function passwordNeeded() {
  return Object.assign(new Error('需要正确的附件密码。'), { code: 'PASSWORD' });
}
async function parseFile(name, bytes, password = '') {
  if (/\.(csv|tsv)$/i.test(name)) return bills.parseText(bytes, { name, source: 'auto' });
  if (/\.xlsx?$/i.test(name)) {
    const xlsx = require('./vendor/xlsx-0.20.3.min');
    const book = xlsx.read(bytes, { type: 'array', dense: true, cellDates: false });
    let found = false,
      skipped = 0;
    const entries = [];
    for (const tab of book.SheetNames) {
      const rows = xlsx.utils.sheet_to_json(book.Sheets[tab], {
        header: 1,
        raw: true,
        defval: '',
        blankrows: false,
      });
      let part;
      try {
        part = bills.parseRows(rows, { name, source: 'auto', date1904: !!book.Workbook?.WBProps?.date1904 });
      } catch {
        continue;
      }
      found = true;
      skipped += part.skipped;
      entries.push(...part.entries);
    }
    if (!found) throw new Error('Excel 中没有识别到账单表格。');
    return { entries, skipped };
  }
  if (/\.pdf$/i.test(name)) {
    throw new Error('暂不支持云端 PDF 对账单解析，请先导出 CSV、Excel 或 ZIP 账单。');
  }
  if (/\.zip$/i.test(name)) {
    const { parseBillZip } = await import('./bill-zip.mjs');
    return parseBillZip(
      name,
      bytes,
      (path, data) => parseFile(path, data, password),
      async (_, retry) => {
        if (!password || retry) throw passwordNeeded();
        return password;
      },
    );
  }
  throw new Error('支持微信、支付宝或招商银行导出的 CSV、Excel、PDF 和 ZIP。');
}
module.exports = { parseFile };
