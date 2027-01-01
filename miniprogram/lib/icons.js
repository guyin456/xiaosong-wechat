// Recognize the most specific category name before falling back to its initial.
const groups = [
  ['wallet',/^转账$|手续费/],['coin',/公积金|主业收入|年终|退税/],['heart',/夫妻俩出去/],
  ['gift',/夫妻俩）/],['basket',/食材/],['drop',/矿泉水|^燃气$/],['bag',/^日常$/],
  ['shirt',/鞋服/],['pot',/厨房用品/],['sofa',/电器/],['hat',/网课/],['lipstick',/彩妆/],
  ['phone',/AI订阅|AI调用|AI其他/],['wifi',/iCloud|网盘/],['movie',/视频会员/],
  ['ball',/攀岩|拳击/],['ticket',/演唱会|彩票/],['car',/大巴/],['care',/问诊|治疗|保健品/],
  ['parcel',/搬家/],['lotion',/保洁/],
  ['taxi',/打车|出租车|网约车/],
  ['bike',/骑行|单车|自行车/],
  ['charge',/充电|电费/],
  ['ticket',/门票|过路费|演出|签证/],
  ['luggage',/旅行度假|箱包|差旅|寄养/],
  ['bottle',/酒水|啤酒/],
  ['camera',/摄影|相机/],
  ['wifi',/宽带|流量|云存储/],
  ['headset',/影音|音乐|耳机/],
  ['tooth',/牙科|牙医/],
  ['scissors',/理发|剪发|手作/],
  ['lotion',/护肤|洗护|美容|个护|清洁/],
  ['lipstick',/美妆|化妆|美甲/],
  ['shield',/金融保险|车险|医疗险|意外险|寿险|保险/],
  ['milk',/奶粉|奶瓶|早教/],
  ['parcel',/快递|收纳|二手/],
  ['lamp',/灯具|学习用品|文具/],
  ['hat',/考试|培训|学费|托育/],
  ['bed',/住宿|家纺|酒店/],
  ['shoe',/鞋靴|运动鞋/],
  ['pot',/厨具|聚餐/],
  ['oven',/烘焙|烤箱/],['skewer',/夜宵|烧烤/],['juice',/饮品|饮料|果汁/],
  ['repair',/维修|装修|家政|养车/],
  ['tea',/奶茶|果茶/],
  ['pie',/统计|报表/],
  ['jar',/钱罐|储蓄/],
  ['duo',/双人|家庭账本|亲子/],
  ['toast',/早饭|早餐|面包/],['rice',/午餐|午饭|便当/],['moon',/晚餐|晚饭/],
  ['takeout',/外卖|美团|饿了么/],['basket',/买菜|蔬菜|超市|菜场/],['apple',/水果|果蔬/],
  ['cake',/甜|零食|蛋糕/],['cup',/咖啡|茶|酒吧/],['bowl',/餐|吃|饭|饮食|美食|食品/],
  ['fuel',/加油|油费/],['train',/公交|地铁|高铁|火车/],['plane',/机票|旅游|旅行|飞机/],
  ['car',/交通|出行|车|停车/],['shirt',/衣|服饰|穿搭/],['bag',/购物|日用|买|包包|美妆/],
  ['phone',/手机|话费|通讯|会员|数码|宽带|通信|订阅/],['key',/租|物业/],['drop',/水电燃气|电费|水费/],
  ['sofa',/家具|装修|家纺|家电|家居|维修/],['home',/住|房|居家/],['movie',/电影|影视|娱乐|休闲/],
  ['game',/游戏|玩具/],['ball',/运动|健身|球类/],['pill',/药/],['care',/医|看病|健康|体检/],
  ['letter',/红包|随礼|礼金/],['gift',/礼物|人情|礼品|社交/],['book',/学习|书籍|教育|课程|学费/],
  ['paw',/宠物|猫|狗|萌宠/],['baby',/孩子|育儿|托育|奶粉|宝宝/],['coin',/工资|薪|奖金|加班/],
  ['wallet',/报销|收入|退款|存款/],['chart',/理财|利息|分红|基金|投资/],['briefcase',/兼职|工作|副业|办公/],
  ['leaf',/花园|花草|绿植/],['heart',/爱|父母|孝敬|家庭|恋爱|聚餐|聚会/],['star',/爱好|收藏/],
  ['tag',/待分类/],['more',/其他/]
];
const { forIcon } = require('./accents');
const { canonical, expenses, incomes,couple } = require('./catalog');
const ids = groups.map(([id]) => id);
const url = id => '/assets/categories/' + (ids.includes(id) ? id : 'tag') + '.svg';
// Keep related symbols together in the six-column picker.
const order=[
  'bowl toast rice moon takeout pot','cup tea juice apple cake skewer','basket oven bottle bag shirt shoe',
  'train taxi car bike fuel charge','plane luggage ticket bed camera phone','home key drop sofa lamp repair',
  'book hat briefcase wifi headset parcel','care pill tooth lotion lipstick scissors','gift letter heart baby milk duo',
  'ball movie game star paw leaf','coin wallet chart jar pie shield','tag more',
].join(' ').split(' ');
const palette = order.map(id=>({id,src:url(id),label:groups.find(([key])=>key===id)[1].source.split('|')[0]}));
// Unknown personal labels use their own initial, even under a familiar parent.
// Keep glyphs as native text: no external font, generated SVG or user markup.
const prefix=kind=>kind==='income'?'i:':'e:';
function initial(path='') {
  const name=String(path || '').split(' / ').pop().trim();
  const letters=name.match(/[\p{L}\p{N}]\p{M}*/u);
  const first=letters?.[0] || name.match(/[\p{S}](?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{S})*/u)?.[0] || Array.from(name)[0];
  return first ? first.replace(/[a-z]/g,c=>c.toUpperCase()) : '字';
}
function automatic(path,kind) {
  const [parent,sub] = path.split(' / ');
  const tree=kind==='income'?incomes:expenses;
  const group=kind==='income'?parent:canonical(parent);
  const match=groups.find(([,re])=>re.test(sub || parent));
  if (match) return match[0];
  if (couple[kind]?.[parent]?.includes?.(sub)) return groups.find(([,re])=>re.test(parent))?.[0] || 'wallet';
  if (!Array.isArray(tree[group]) || sub && !tree[group].includes(sub)) return path ? 'text' : 'tag';
  return groups.find(([,re])=>re.test(group))?.[0] || (kind==='income'?'wallet':'tag');
}
function icon(path = '',kind,catalog) {
  const id = catalog?.icons?.[prefix(kind)+path];
  if (id==='text' || ids.includes(id)) return id;
  return automatic(path,kind);
}
function letters(path,kind,catalog) {
  // Keep the component binding a string, like the existing SVG paths.
  return 'text:'+tone(path,kind,catalog)+':'+initial(path);
}
// The same symbol (e.g. a charging plug) can belong to two default groups.
// Only those combinations need another local asset. An explicit icon always
// keeps the appearance the user saw in the picker.
function picture(path = '',kind,catalog) {
  const id = icon(path,kind,catalog);
  if (id==='text') return letters(path,kind,catalog);
  const [group,sub] = path.split(' / ');
  if (!sub) return url(id);
  const parent = canonical(group);
  const tree = kind === 'income' ? incomes : expenses;
  const code = kind === 'income' ? 'i:' : 'e:';
  if ((!Array.isArray(tree[parent]) || !tree[parent].includes(sub)) && !couple[kind]?.[group]?.includes?.(sub) ||
      catalog?.icons?.[code + path] || catalog?.icons?.[code + group]) return url(id);
  const family = tone(parent,kind);
  return family === forIcon(id) ? url(id) : '/assets/categories/' + family + '/' + id + '.svg';
}
function tone(path = '',kind = 'expense',catalog) {
  const main=path.split(' / ')[0];
  const chosen=icon(main,kind,catalog);
  if (chosen!=='text') return forIcon(chosen);
  const original=automatic(main,kind);
  if (original!=='text') return forIcon(original);
  let hash=0;
  for (const c of main) hash=(hash*31+c.codePointAt(0))>>>0;
  return ['blue','rose','violet','apricot','honey'][hash%5];
}
function jarTone(paths, name, catalog) {
  if (!paths?.length) return tone(name,'expense',catalog);
  const groups = new Set(paths.map(path => canonical(path.split(' / ')[0])));
  return groups.size === 1 ? tone(paths[0],'expense',catalog) : 'slate';
}
module.exports = {icon,url,picture,palette,tone,jarTone,initial,letters};
