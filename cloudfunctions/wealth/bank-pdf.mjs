import engine from './engine.js';
const bills = engine.CashBills;
import { getDocument, GlobalWorkerOptions, PasswordResponses } from './vendor/pdf.min.mjs';

import { bankTable } from './bank-table.mjs';

GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;

export async function parseBankPdf(bytes, source, name, askPassword) {
  if (!['auto', 'cmb'].includes(source)) throw new Error('PDF 导入目前支持招商银行交易流水。');
  const task = getDocument({ data: bytes, isEvalSupported: false, disableFontFace: true, useWasm: false });
  if (askPassword) task.onPassword = (updatePassword, reason) => {
    askPassword(name, reason === PasswordResponses.INCORRECT_PASSWORD)
      .then((password) => updatePassword(password ?? new Error('已取消打开 PDF。')), updatePassword);
  };
  try {
    const document = await task.promise;
    if (document.numPages > 150) throw new Error('PDF 超过 150 页，请按时间段导出后分别导入。');
    const table = bankTable(source,name,bills);
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      table.page((await page.getTextContent()).items);
      page.cleanup();
    }
    return table.finish();
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('此 PDF 有打开密码。可在本机解密另存后再上传。');
    if (error.name === 'InvalidPDFException') throw new Error('该文件无法读取，请重新导出流水。');
    throw error;
  } finally {
    await task.destroy();
  }
}
