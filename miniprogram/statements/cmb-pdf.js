const PDF = require('./vendor/pdf-lib-1.17.1.min');
const { bankTable } = require('./bank-table');
const { CashBills } = require('../lib/engine');
const unsupported = () => new Error('这份 PDF 的排版暂不支持本机读取。可导入网页版导出的账单备份。');
const name = PDF.PDFName.of;
function binary(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 4096)
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
  return out;
}
function streamText(stream) {
  if (!(stream instanceof PDF.PDFRawStream)) throw unsupported();
  const bytes = PDF.decodePDFRawStream(stream).decode();
  if (bytes.length > 8 * 1024 * 1024) throw unsupported();
  return binary(bytes);
}
function fromUtf16(hex) {
  if (!hex || hex.length % 4) throw unsupported();
  return hex
    .match(/.{4}/g)
    .map((v) => String.fromCharCode(parseInt(v, 16)))
    .join('');
}
function fontMap(font) {
  const stream = font.lookup(name('ToUnicode'));
  if (!stream || font.lookup(name('Encoding'))?.toString() !== '/Identity-H') throw unsupported();
  const src = streamText(stream),
    map = new Map();
  for (const section of src.matchAll(/beginbfchar\b([\s\S]*?)endbfchar/g)) {
    for (const m of section[1].matchAll(/<([0-9a-f]{4})>\s*<([0-9a-f]+)>/gi))
      map.set(parseInt(m[1], 16), fromUtf16(m[2]));
  }
  for (const section of src.matchAll(/beginbfrange\b([\s\S]*?)endbfrange/g)) {
    for (const m of section[1].matchAll(
      /<([0-9a-f]{4})>\s*<([0-9a-f]{4})>\s*(?:<([0-9a-f]+)>|\[([^\]]*)\])/gi,
    )) {
      const start = parseInt(m[1], 16),
        end = parseInt(m[2], 16);
      const list = m[4] && Array.from(m[4].matchAll(/<([0-9a-f]+)>/gi), (x) => x[1]);
      if (end < start || end - start > 65535 || (!list && m[3].length > 8)) throw unsupported();
      for (let code = start; code <= end; code++) {
        const hex = list
          ? list[code - start]
          : (parseInt(m[3], 16) + code - start).toString(16).padStart(m[3].length, '0');
        map.set(code, fromUtf16(hex));
      }
    }
  }
  if (!map.size) throw unsupported();
  return map;
}
// Bank exports place each cell in its own PDF text object. Reject other text layouts
// rather than assigning unknown text or coordinates to a financial transaction.
function* tokens(str) {
  const token = /\s+|%[^\r\n]*|[()]|<[0-9A-Fa-f\s]*>|[^\s()<>\[\]%]+|./gy;
  let m;
  while ((m = token.exec(str))) {
    const s = m[0];
    if (/\s/.test(s[0]) || s[0] === '%') continue;
    if (s !== '(') {
      yield s;
      continue;
    }
    const from = token.lastIndex;
    let depth = 1,
      i = from;
    for (; i < str.length && depth; i++) {
      if (str[i] === '\\') i++;
      else if (str[i] === '(') depth++;
      else if (str[i] === ')') depth--;
    }
    if (depth) throw unsupported();
    token.lastIndex = i;
    yield str.slice(from - 1, i);
  }
}
function textFragments(source, fonts, cache) {
  const out = [],
    args = [],
    stateStack = [];
  let font = '',
    x = 0,
    y = 0,
    inText = false,
    shown = false,
    transform = [1, 0, 0, 1, 0, 0];
  for (const t of tokens(source)) {
    if (t[0] === '/' || t[0] === '<' || t[0] === '(' || /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(t)) {
      args.push(t);
      continue;
    }
    const n = args.map(Number);
    if (t === 'q') stateStack.push({ font, transform });
    else if (t === 'Q') {
      const z = stateStack.pop();
      if (!z) throw unsupported();
      font = z.font;
      transform = z.transform;
    } else if (t === 'cm') {
      const [a, b, c, d, e, f] = transform,
        [g, h, i, j, k, l] = n;
      transform = [
        a * g + c * h,
        b * g + d * h,
        a * i + c * j,
        b * i + d * j,
        a * k + c * l + e,
        b * k + d * l + f,
      ];
    } else if (t === 'BT') {
      inText = true;
      shown = false;
      x = y = 0;
    } else if (t === 'ET') inText = false;
    else if (t === 'Tf') font = args[0];
    else if (inText && (t === 'Td' || t === 'TD')) {
      x += n[0];
      y += n[1];
    } else if (inText && t === 'Tm') {
      if (n[1] !== 0 || n[2] !== 0) throw unsupported();
      x = n[4];
      y = n[5];
    } else if (inText && t === 'Tj') {
      if (shown || !font || args.length !== 1) throw unsupported();
      const obj = fonts.lookup(name(font.slice(1)));
      if (!obj) throw unsupported();
      if (!cache.has(obj)) cache.set(obj, fontMap(obj));
      const map = cache.get(obj),
        s = args[0];
      const bytes =
        s[0] === '<'
          ? PDF.PDFHexString.of(s.slice(1, -1)).asBytes()
          : PDF.PDFString.of(s.slice(1, -1)).asBytes();
      if (bytes.length % 2) throw unsupported();
      let text = '';
      for (let i = 0; i < bytes.length; i += 2) {
        const glyph = map.get(256 * bytes[i] + bytes[i + 1]);
        if (glyph == null) throw unsupported();
        text += glyph;
      }
      const [a, b, c, d, e, f] = transform;
      out.push({ str: text, transform: [a, b, c, d, a * x + c * y + e, b * x + d * y + f] });
      shown = true;
    } else if (inText && ['TJ', "'", '"', 'T*'].includes(t)) throw unsupported();
    args.length = 0;
  }
  return out;
}
async function parseBank(bytes, fileName) {
  let doc;
  try {
    doc = await PDF.PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    if (/encrypt|password/i.test(error.message))
      throw new Error('这份 PDF 有打开密码，请在本机解密后再选文件。');
    throw unsupported();
  }
  if (doc.getPageCount() > 150) throw new Error('PDF 超过 150 页，请分段导出。');
  const table = bankTable('auto', fileName, CashBills),
    cache = new Map();
  for (const page of doc.getPages()) {
    const res = page.node.Resources(),
      fonts = res?.lookup(name('Font')),
      contents = page.node.Contents();
    if (!fonts || !contents) throw unsupported();
    // A Form XObject can contain additional text. Do not silently ignore those pages.
    const pictures = res.lookup(name('XObject'));
    if (
      pictures
        ?.entries()
        .some(([, r]) => doc.context.lookup(r)?.dict?.get(name('Subtype'))?.toString() === '/Form')
    )
      throw unsupported();
    const streams =
      contents instanceof PDF.PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
    const items = [];
    for (const stream of streams) items.push(...textFragments(streamText(stream), fonts, cache));
    if (!items.some((item) => /记账日期/.test(item.str)) || !items.some((item) => /交易金额/.test(item.str)))
      throw unsupported();
    table.page(items);
  }
  return table.finish();
}
module.exports = { parseBank };
