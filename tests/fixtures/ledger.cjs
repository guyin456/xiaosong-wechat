const month = '2026-12';
const settings = {
  spend: 7000,
  livingItems: { food: 1600, transport: 600 },
  recurring: [{ type: 'rent', id: 'rent', name: '房租', amount: 14400, interval: 3, anchor: '2026-11-23' }],
  annualExpenses: [{ id: 'trip', name: '年度旅行', firstDue: '2027-06-01', reserveFrom: '2026-06-01', amount: 6000 }],
};

function entries(withLunch = false) {
  const meals = [
    ['01', '早餐店', 22], ['02', '手冲咖啡', 32], ['03', '家常菜馆', 118],
    ['05', '周末聚餐', 168], ['07', '面包房', 46], ['08', '咖啡店', 26],
    ['10', '日式定食', 65], ['11', '午餐', 38], ['13', '晚餐', 122],
    ['15', '早餐', 16], ['17', '午餐', 42], ['19', '晚餐', 85],
  ];
  if (withLunch) meals.push(['20', '午餐', 60]);
  const rides = [['01', '地铁', 6], ['04', '打车', 48], ['06', '高铁', 72], ['10', '公交', 3], ['15', '打车', 36]];
  const record = (category, source) => ([day, merchant, amount], index) => ({
    key: source + '-' + index,
    date: month + '-' + day,
    time: '',
    merchant,
    source,
    kind: 'expense',
    category,
    cents: amount * 100,
  });
  return [...meals.map(record('餐饮', 'wechat')), ...rides.map(record('交通出行', 'alipay'))];
}

module.exports = { month, settings, entries };
