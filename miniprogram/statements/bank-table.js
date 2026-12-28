const date = String.raw`(?:\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?|\d{8})`;
const currency = '人民币(?:元)?|[A-Z]{3}';
const amount = String.raw`[+\-−]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})`;
const looksLikeTransaction = new RegExp('^' + date + '\\s*(?:' + currency + ')', 'i');
const transaction = new RegExp('^(' + date + ')\\s*(' + currency + ')\\s*(' + amount + ')\\s+(' + amount + ')(?:\\s+(.*))?$', 'i');
const textOf = (fragments) => fragments.map((fragment) => fragment.text).join(' ').normalize('NFKC');

function linesOf(items) {
  const fragments = items.filter((item) => item.str?.trim()).map((item) => ({
    text: item.str.trim(), x: item.transform[4], y: item.transform[5],
  })).sort((left, right) => right.y - left.y || left.x - right.x);
  const lines = [];
  for (const fragment of fragments) {
    let current = lines.at(-1);
    if (!current || Math.abs(current.y - fragment.y) > 2.5) {
      current = { y: fragment.y, fragments: [] };
      lines.push(current);
    }
    current.fragments.push(fragment);
  }
  return lines.map((line) => {
    const fragments = line.fragments.sort((left, right) => left.x - right.x);
    return { fragments, text: textOf(fragments) };
  });
}

function bankTable(source, name, bills) {
  const rows = [['记账日期', '货币', '交易金额', '交易摘要', '对手信息']];
  let skipped = 0;
  let bankFound = source === 'cmb' || /招商银行|招行|cmb/i.test(name);
  return {
    page(items) {
      const lines = linesOf(items);
      const header = lines.find(({ text }) => /记账日期.*交易金额.*余额/.test(text));
      const counterparty = header?.fragments.find(({ text }) => /^(对手信息|对方信息)$/.test(text.trim()));
      for (const { fragments, text: line } of lines) {
        bankFound ||= /招商银行|CHINA\s+MERCHANTS\s+BANK|记账日期.*交易金额.*余额/i.test(line);
        if (!looksLikeTransaction.test(line)) continue;
        const match = line.match(transaction);
        if (!match) { skipped += 1; continue; }
        const [, day, currency, amount, , summary = ''] = match;
        const boundary = counterparty ? counterparty.x - 2 : Infinity;
        const left = textOf(fragments.filter(({ x }) => x < boundary)).match(transaction);
        const merchant = left ? textOf(fragments.filter(({ x }) => x >= boundary)) : '';
        rows.push([day.replaceAll('.', '-'), currency, amount, left ? (left[5] || '') : summary, merchant]);
      }
    },
    finish() {
      if (!bankFound || rows.length === 1) throw new Error('未读到招商银行的文字流水。可改用 CSV 或 Excel。');
      const parsed = bills.parseRows(rows, { source: 'cmb', name, bankPdf: true });
      return { ...parsed, skipped: parsed.skipped + skipped };
    },
  };
}

module.exports={bankTable};
