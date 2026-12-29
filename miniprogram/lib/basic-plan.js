function amount(token) {
  if (/^\d/.test(token)) {
    const multiplier = token.endsWith('万') ? 10000 : token.endsWith('千') ? 1000 : 1;
    return Math.round(parseFloat(token) * multiplier * 100) / 100;
  }
  const digits = '零一二三四五六七八九';
  const units = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  const [integer, fraction] = token.replace(/两/g, '二').split('点');
  let total = 0, partial = 0, digit = 0, unit = 1;
  for (const char of integer) {
    if (digits.includes(char)) {
      if (char === '零') unit = 1;
      digit = digits.indexOf(char);
    } else if (char === '万') {
      total = (partial + digit) * 10000;
      partial = 0;
      digit = 0;
      unit = 10000;
    } else {
      unit = units[char];
      partial += (digit || 1) * unit;
      digit = 0;
    }
  }
  const tail = fraction ? Number('0.' + Array.from(fraction, (char) => digits.indexOf(char)).join('')) : 0;
  return total + partial + digit * (unit > 10 ? unit / 10 : 1) + tail;
}
function interpret(body) {
  const text = body.message.trim().replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\s+/g, '');
  const answer = (reply) => ({ intent: 'ask', reply, changes: [] });
  if (/家庭|一起攒|共同开销|另一半|夫妻|老婆|老公/.test(text))
    return answer('在首页点「家庭账本」记共同开销或存钱。个人对话不会自动共享。');
  if (/[?？]|假如|如果|假设|举例|试算|能不能|能存|多久|合适|多少|不想|不要|取消|删除|不是|不再/.test(text)) {
    if (body.bills && /账单|开销|消费|支出/.test(text)) return answer(body.bills.month + ' 的净支出是 ' + body.bills.net + '。');
    return answer(body.scenario || (body.summary?.monthly ? '当前建议每月先存 ' + body.summary.monthly + '。' :
      '可以先告诉我每月到手工资、存款和生活费，例如「每月到手 12000，存款 3 万，生活费 4500」。'));
  }
  const changes = [];
  const labels = {
    pay: '每月到手|到手工资|到手|税后月薪|月薪|工资|税前工资|税前月薪|税后工资|月收入|月入',
    cash: '存款余额|现有存款|当前存款|存款|现金|余额|已攒',
    spend: '月生活费|生活费|每月花销|每月开支|每月支出|每月开销|月开支|月支出',
    savingsTarget: '存钱目标|储蓄目标|想存到|目标存款|攒够|目标',
    bonusMonths: '年终奖',
    insurance: '社保公积金|五险一金',
    rent: '月租金|月租|房租',
    food: '餐饮费|餐饮|伙食费|饭费',
    transport: '交通费|交通',
  };
  const prefix = '(?:每月|每个月|一共|共|共计|总计|现在|大概|大约|调整为|调整到|改成|改为|为|是|有|花|要|[:：¥￥])*';
  const number = '(\\d+(?:\\.\\d{1,2})?[万千]?|[零一二两三四五六七八九十百千万点]+)';
  for (const [key, names] of Object.entries(labels)) {
    const match = new RegExp('(?:' + names + ')' + prefix + number).exec(text);
    if (!match) continue;
    const value = amount(match[1]);
    if (!Number.isFinite(value)) continue;
    if (key === 'bonusMonths' && !match[0].endsWith('万') && !/年终奖.{1,10}个?月/.test(text)) continue;
    if (key === 'bonusMonths' && value > 120) continue;
    if (key === 'rent') {
      const quarterly = /季付|每季度|三个月一|3个月一|按季/.test(text);
      const total = /(?:每季|季度|三个月|3个月)(?:度)?房租/.test(text);
      changes.push({ op: 'upsert', kind: 'rent', amount: total ? value / 3 : value,
        months: quarterly || total ? 3 : /月付/.test(text) ? 1 :
          body.draft?.items?.find((item) => item.kind === 'rent')?.months || 1 });
    } else if (key === 'food' || key === 'transport') {
      changes.push({ op: 'upsert', kind: 'living_daily', id: key,
        name: key === 'food' ? '餐饮' : '交通', amount: value });
    } else {
      changes.push({ op: 'fact', key, value });
      if (key === 'pay') changes.push({ op: 'fact', key: 'basis',
        value: /到手|税后/.test(text) ? 'net' : /税前/.test(text) ? 'gross' : body.draft?.facts?.basis || 'gross' });
    }
  }
  // Limit the basic fallback to explicit monthly commitments. A loan
  // balance or a one-off payment must not silently become a monthly expense.
  if (/每月|每个月|月供|固定开支|固定支出|固定开销/.test(text)) {
    for (const name of ['车贷','房贷','物业费','话费','网费','停车费','水电燃气']) {
      const match = new RegExp(name + '(?:月供|每月还|每月付|每个月还)?' + prefix + number).exec(text);
      if (!match) continue;
      const clause = text.slice(0, match.index + match[0].length).split(/[。；;！!]/).pop();
      if (!/(每月|每个月|月供|固定开支|固定支出|固定开销)/.test(clause) ||
          /余额|欠款|还剩|本金|总额|一次性|今天|昨天|年付|季付/.test(clause.split(/[,，、]/).pop())) continue;
      const value = amount(match[1]);
      if (!(value > 0) || value > 1e9) continue;
      const existing = body.draft?.items?.find(row =>
        ['expense','living_fixed'].includes(row.kind) && row.name === name);
      if (existing?.months > 1) continue;
      changes.push({ op:'upsert',kind:existing?.kind || 'expense',name, amount:value,
        ...(existing && { id:existing.id }) });
    }
  }
  const date = /(\d{4})[-年](\d{1,2})[-月](\d{1,2})/.exec(text);
  if (date && /上次|上一次|交租|房租/.test(text)) {
    const rent = changes.find((item) => item.kind === 'rent');
    const anchor = date[1] + '-' + date[2].padStart(2,'0') + '-' + date[3].padStart(2,'0');
    if (rent) rent.anchor = anchor;
    else if (body.draft?.items?.some((item) => item.kind === 'rent'))
      changes.push({ op: 'upsert', kind: 'rent', anchor });
  }
  if (!changes.length) return { intent: 'clarify', changes: [],
    reply: '当前使用基础规划。可以说「每月到手 12000，存款 3 万，生活费 4500，想存到 10 万」。' };
  return { intent: 'update', changes, reply: '请核对下面识别到的金额。' };
}
module.exports = { interpret, amount };
