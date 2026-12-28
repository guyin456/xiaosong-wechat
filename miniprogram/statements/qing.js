const { CashPlan, CashBills } = require('../lib/engine');
const { isQing, signature, samePayment } = require('../lib/history');
const { channels } = require('../lib/journal');

const fields = {
  date: ['实际消费日期','消费日期','交易日期','发生日期','收支日期','账单日期','记账日期','日期','交易时间','消费时间','发生时间','账单时间','日期时间','date','记账时间','记录时间','时间'],
  time: ['时间','时刻','交易时刻','time'],
  kind: ['收支类型','收支','收入支出','收支方向','账单类型','类型','收支类别','交易类型','记账类型','方向','type'],
  amount: ['金额','收支金额','金额cny','金额rmb','账单金额','交易金额','消费金额','发生金额','金额人民币','实际金额','amount'],
  debit: ['支出','支出金额','expense'],
  credit: ['收入','收入金额','income'],
  category: ['一级分类','大分类','主分类','父分类','一级类别','分类名称','账单分类','分类','类别','大类','收支分类','category'],
  sub: ['二级分类','小分类','子分类','二级类别','小类','子类别','子分类名称','subcategory'],
  account: ['账户','账户名称','所属账户','支付方式','支付账户','资产账户','收支账户','账号','收付款账户','付款方式','账户名','账单账户','account'],
  note: ['备注','账单备注','备注信息','说明','详情','描述','内容','明细','note'],
  merchant: ['商家','商户','交易对方','商户名称','对象','交易对象','商家名称','名称','项目'],
  book: ['账本','所属账本','账本名称','账本名','所属账簿','账簿','book'],
  currency: ['币种','货币','货币类型','货币单位','currency'],
  exclude: ['不计收支','不计入收支','不计入统计','不参与统计','是否不计入收支','是否不计收支','不计入总额','不计入','不计入支出','不计入收入'],
  include: ['计入收支','是否计入收支','计入统计','是否计入统计','是否统计','计入总额','是否计入','计入'],
  status: ['状态','交易状态','账单状态','标记'],
  id: ['账单id','账单编号','账单号','记录id','流水号','id'],
};
const labels = { date:'日期', time:'时间', kind:'收支类型', amount:'金额（元）', debit:'支出列', credit:'收入列',
  category:'分类', sub:'子分类', account:'支付账户', note:'备注', merchant:'商户', book:'账本', currency:'币种',
  include:'计入统计', exclude:'不计收支', status:'状态', id:'账单编号' };
const text = value => String(value ?? '').trim();
const normal = value => text(value).normalize('NFKC').replace(/^[\s'\x60\uFEFF]+/, '').trim();
const header = value => normal(value).toLowerCase().replace(/[\s/:()_\-]/g,'').replace(/元$/, '');
const hasName = name => /小青[账帐]/.test(name);

function columns(row) {
  const names = row.map(header), map = {};
  for (const field of Object.keys(fields)) {
    const index = fields[field].map(key => names.indexOf(key)).find(i => i >= 0 && (field !== 'time' || i !== map.date));
    if (index != null) map[field] = index;
  }
  return map;
}
function findHeader(rows) {
  let best = null;
  for (const [i, row] of rows.slice(0, 70).entries()) {
    if (row.filter(v => text(v)).length < 2) continue;
    const map = columns(row);
    const score = Object.keys(map).length + 3 * Number(map.date != null) +
      2 * Number(map.amount != null || map.credit != null || map.debit != null);
    if (!best || score > best.score) best = { i, map, score };
  }
  return best;
}
function looksLike(rows) {
  const head = findHeader(rows);
  if (!head) return false;
  const { map, i } = head;
  return rows.slice(0, i + 1).some(row => row.some(hasName)) ||
    (map.date != null && map.category != null && (map.book != null || map.sub != null) &&
      (map.amount != null || map.credit != null || map.debit != null));
}

function decode(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    const utf16 = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
      bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : '';
    try { return new TextDecoder(utf16 || 'utf-8', { fatal:true }).decode(bytes); } catch {}
  }
  try {
    const raw = require('./vendor/fflate-0.8.2').strFromU8(bytes);
    if (!raw.includes('\ufffd')) return raw;
  } catch {}
  return require('./gb18030').decodeGb18030(bytes);
}
async function read(file, readFile) {
  if (file.size > 12 * 1024 * 1024) throw new Error('请分段导出，每份不超过 12 MB。');
  if (!/\.(csv|tsv|xlsx?)$/i.test(file.name)) throw new Error('请先解压，选择 Excel 或 CSV 明细文件。');
  const bytes = new Uint8Array(await readFile(file.path));
  const XLSX = require('./vendor/xlsx-0.20.3.min');
  const csv = /\.(csv|tsv)$/i.test(file.name);
  let book;
  try {
    const content = csv ? decode(bytes).replace(/^\uFEFF/,'') : bytes;
    book = XLSX.read(content, { type:csv ? 'string' : 'array', dense:true, raw:true,
      cellDates:false, cellFormula:false, cellHTML:false, cellText:false, bookVBA:false });
  } catch { throw new Error('文件打开失败。请先解密，或从小青账重新导出明细。'); }
  const tabs = [];
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    if (!sheet?.['!ref']) continue;
    const range = XLSX.utils.decode_range(sheet['!ref']);
    if (range.e.c > 255 || (range.e.r + 1) * (range.e.c + 1) > 2000000)
      throw new Error('表格过大，请按年份分别导出明细。');
    const rows = XLSX.utils.sheet_to_json(sheet, { header:1, raw:true, defval:'', blankrows:true });
    const head = findHeader(rows);
    if (!head || head.i >= rows.length - 1) continue;
    tabs.push({ name, rows, head, offset:range.s.r, date1904:!!book.Workbook?.WBProps?.date1904 });
  }
  if (!tabs.length) throw new Error('没找到明细。请选择有表头、日期和金额的原始文件。');
  return tabs.sort((a,b) => b.head.score - a.head.score);
}

function stamp(value, clock, date1904) {
  const pad = v => String(v).padStart(2,'0');
  let date, time = normal(clock);
  const raw = normal(value);
  if (/^\d{5}(\.\d+)?$/.test(raw)) {
    const iso = new Date(Math.round((Number(raw) + (date1904 ? 1462 : 0) - 25569) * 86400000)).toISOString();
    date = iso.slice(0,10);
    if (!time && !Number.isInteger(Number(raw))) time = iso.slice(11,19);
  } else {
    const parts = raw.match(/^(\d{4})[-./年]?(\d{1,2})[-./月]?(\d{1,2})日?(?:[ T]+(.*))?$/);
    if (!parts) return null;
    date = parts[1] + '-' + pad(parts[2]) + '-' + pad(parts[3]);
    if (!time) time = parts[4] || '';
  }
  if (!CashPlan.validDay(date)) return null;
  if (typeof clock === 'number' && clock >= 0 && clock < 1)
    time = new Date(Math.round(clock * 86400000)).toISOString().slice(11,19);
  const t = time.match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?/);
  return { date, time:t && Number(t[1]) < 24 ? pad(t[1]) + ':' + t[2] + ':' + (t[3] || '00') : '' };
}
function cents(value) {
  const raw = normal(value).replace(/CNY|RMB|人民币|[¥元\s]/gi,'').replace(/−/g,'-');
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2}0*)?$/.test(raw)) return null;
  const n = Math.round(Number(raw.replace(/,/g,'')) * 100);
  return Number.isSafeInteger(n) && Math.abs(n) <= 99999999999 ? n : null;
}
function account(value) {
  if (/微信|零钱|财付通/.test(value)) return 'wechat';
  if (/支付宝|花呗|余额宝/.test(value)) return 'alipay';
  if (/银行卡|银行|信用卡|储蓄卡|借记卡|招行|中行|工行|农行|建行|交行/.test(value)) return 'bank';
  return /^(现金|现金账户|现金钱包)$/.test(value) ? 'cash' : 'any';
}
function categorize(label) {
  const category = CashBills.categorize(label);
  if (category !== '待分类') return category;
  if (/早饭|早[午晚]?餐|午餐|晚餐|三餐|买菜|伙食|餐费|吃饭|饮食|饮料|饮品|奶茶|水果/.test(label)) return '餐饮';
  if (/租房/.test(label)) return '房租';
  if (/衣物|衣服|衣饰|日常用品/.test(label)) return '日用购物';
  return '其他';
}
// Same two rolling hashes as the statement parser. The file name and row order
// are not part of an identity. A suffix keeps indistinguishable real purchases.
function fingerprint(parts) {
  const s = JSON.stringify(parts);
  let a = 2166136261, b = 2246822519;
  for (let i=0; i<s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = Math.imul(b ^ s.charCodeAt(i), 3266489917);
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}
const clip = (s,n) => s.slice(0,n).replace(/[\uD800-\uDBFF]$/, '');
const flag = v => /^(是|1|true|√|不计|不计入|不计收支|不计入收支|不计入统计)$/i.test(v);
const off = v => /^(否|0|false|×|不计|不计入|不计收支|不计入收支|不计入统计)$/i.test(v);

function parse(tab, map, signed = false) {
  if (map.date == null || (map.amount == null && map.debit == null && map.credit == null))
    throw new Error('请在「调整列对应」里选择日期和金额列。');
  if (new Set(Object.values(map)).size !== Object.keys(map).length)
    throw new Error('同一列只能对应一个字段，请检查列对应。');
  const result = [], counts = new Map();
  for (let i = tab.head.i + 1; i < tab.rows.length; i++) {
    const row = tab.rows[i];
    if (!row.some(v => text(v))) continue;
    const get = field => normal(row[map[field]]);
    const when = stamp(row[map.date], row[map.time], tab.date1904);
    const book = get('book'), direction = get('kind'), status = get('status');
    const category = [get('category'), get('sub')].filter(Boolean).join(' / ');
    const line = { number:i + 1 + (tab.offset || 0), date:when?.date || '', book };
    const skip = reason => result.push({ ...line, reason });
    if (!when) { skip('日期无效或汇总行'); continue; }
    if (flag(get('exclude')) || off(get('include')) || /不计|已撤销|已删除|失败|已取消|未支付/.test(status + direction + category)) {
      skip('未计入收支或已取消'); continue;
    }
    if (get('currency') && !/^(CNY|RMB|人民币|人民币元|元|¥|156)$/i.test(get('currency'))) {
      skip('非人民币或币种不明'); continue;
    }
    if (/转账|转入|转出|划转|还款|借入|借出|借贷|借款|收债|还债|提现|账户调整|余额调整|信用卡还|偿还|理财赎回|内部调拨/.test(direction + ' ' + category)) {
      skip('转账、还款或账户变动'); continue;
    }
    let amount, kind;
    if (map.amount != null) {
      amount = cents(get('amount'));
    } else {
      const debit = cents(get('debit')), credit = cents(get('credit'));
      if ((!!debit === !!credit) || (get('debit') && debit == null) || (get('credit') && credit == null)) {
        skip('收支两列金额不明确'); continue;
      }
      amount = debit || credit;
      kind = debit ? 'expense' : 'income';
    }
    if (!amount) { skip('金额为零或格式不明'); continue; }
    const splitKind = kind;
    if (/^(退款|退货|退回|退款收入|消费退款|退费)$/.test(direction) || /(?:^| \/ )(退款|退费|退货退款)$/.test(category)) kind = 'refund';
    else if (/^(支出|支|消费|付款|开支|expense)$/i.test(direction)) kind = 'expense';
    else if (/^(收入|收|收款|进账|income)$/i.test(direction)) kind = 'income';
    else if (direction) kind = '';
    else if (!kind && signed && map.kind == null && map.amount != null) kind = amount < 0 ? 'expense' : 'income';
    if (!kind || (splitKind && splitKind !== kind && !(splitKind === 'income' && kind === 'refund'))) {
      skip('收支类型不明'); continue;
    }
    if (kind === 'income' && amount < 0) { skip('负收入需核对'); continue; }

    const channel = account(get('account')), value = Math.abs(amount);
    const note = text(row[map.note]), merchant = text(row[map.merchant]);
    const detail = [book, category || (book ? '待分类' : ''), channel === 'any' ? '' : channels[channel]].filter(Boolean).join(' · ');
    const name = [merchant, note].filter(Boolean).join(' · ') || category || (kind === 'income' ? '收入' : '消费');
    const id = get('id');
    const validId = id && !/^[-/]+$/.test(id);
    const base = fingerprint([book, when.date, when.time, value, kind, channel,
      ...(validId ? [id] : [category, merchant, note])]);
    const ordinal = (counts.get(base) || 0) + 1;
    if (validId && ordinal > 1) { skip('本表同一账单编号重复'); continue; }
    counts.set(base, ordinal);
    const entry = { ...when, cents:value, source:'other', key:'other:xq1:' + channel + ':' + base + ':' + ordinal,
      kind, category:categorize(category), merchant:clip(name,120), description:clip(detail,160), channel:'', method:'', order:'' };
    result.push({ ...line, entry, clipped:name.length > 120 || detail.length > 160 });
  }
  return result;
}

function preview(lines, existing, separate = new Set()) {
  const known = new Set(existing.map(row => row.key));
  const incoming = new Set(lines.map(row => row.entry?.key));
  const groups = new Map();
  for (const row of existing) {
    if (row.deleted || (isQing(row) && incoming.has(row.key))) continue;
    const key = signature(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const entries = [], skipped = [], totals = { expense:0, income:0, refund:0 };
  let repeat = 0, conflict = 0, clipped = 0;
  for (const line of lines) {
    const e = line.entry;
    if (!e) { skipped.push(line); continue; }
    if (known.has(e.key)) { repeat++; skipped.push({ ...line, reason:'已迁入' }); continue; }
    const group = groups.get(signature(e));
    const similar = group?.find(row => samePayment(row, e));
    if (similar && !separate.has(e.key)) {
      conflict++;
      const label = similar.manualNote || similar.merchant || similar.description || similar.reportCategory;
      skipped.push({ ...line, similar:true, reason:'已有同日同额记录' + (label ? ' · ' + clip(label,30) : '') });
      continue;
    }
    entries.push(similar ? { ...e, chosenKind:e.kind } : e);
    totals[e.kind] += e.cents;
    if (!Number.isSafeInteger(totals[e.kind])) throw new Error('合计金额过大，请分开导出。');
    if (line.clipped) clipped++;
  }
  return { entries, skipped, totals, repeat, conflict, clipped };
}
module.exports = { labels, columns, read, parse, preview, looksLike, hasName, decode };
