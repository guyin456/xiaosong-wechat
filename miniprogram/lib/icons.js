// Recognize the most specific category name before falling back to its initial.
const groups = [
  ['swap',/^转账$|资金周转/],
  ['receipt',/^报销$|其他报销/],
  ['trophy',/^年终$|年终奖/],
  ['home',/^公积金$|^住宿$/],
  ['jar',/余额宝/],
  ['heart',/小荷包|夫妻俩出去|日常红包|老婆红包/],
  ['bank',/银行卡利息/],
  ['wallet',/支付宝利息|手续费/],
  ['chart',/微信利息/],
  ['letter',/长辈&小孩红包|老公红包/],
  ['clink',/^请客$/],
  ['coin',/主业收入|退税|^随礼$/],
  ['bowl',/周末午餐/],
  ['skewer',/周末晚餐|夜宵|烧烤/],
  ['takeout',/周末早餐|外卖|美团|饿了么/],
  ['water',/矿泉水/],
  ['basket',/食材|买菜|蔬菜|超市|菜场/],
  ['gift',/夫妻俩）/],
  ['pill',/保健品|药/],
  ['handbag',/包包/],
  ['tv',/^电器$/],
  ['beauty',/医美|美容仪器/],
  ['pot',/厨房用品|厨具|聚餐/],
  ['shirt',/鞋服|衣|服饰|穿搭/],
  ['hat',/网课|考试|培训|学费|托育/],
  ['lipstick',/彩妆|美妆|化妆|美甲/],
  ['subway',/公交地铁/],
  ['bullet',/高铁/],
  ['bus',/大巴/],
  ['flame',/^燃气$/],
  ['broom',/保洁/],
  ['parcel',/搬家|快递|收纳|二手/],
  ['sun',/^日常$/],
  ['washer',/洗衣洗鞋/],
  ['dumbbell',/健身/],
  ['spa',/^休闲$/],
  ['mountain',/攀岩/],
  ['glove',/拳击/],
  ['headset',/演唱会|影音|音乐|耳机/],
  ['ticket',/彩票|门票|过路费|演出|签证/],
  ['stetho',/问诊/],
  ['bandage',/治疗/],
  ['code',/AI调用|API/i],
  ['star',/AI其他|爱好|收藏/i],
  ['spark',/会员租用|AI订阅/i],
  ['cloud',/iCloud/i],
  ['movie',/视频会员|电影|影视|娱乐|休闲/],
  ['wifi',/网盘|宽带|流量|云存储/],
  ['taxi',/打车|出租车|网约车/],
  ['bike',/骑行|单车|自行车/],
  ['charge',/充电|电费/],
  ['luggage',/旅行度假|箱包|差旅|寄养/],
  ['bottle',/酒水|啤酒/],
  ['camera',/摄影|相机/],
  ['tooth',/牙科|牙医/],
  ['scissors',/理发|剪发|手作/],
  ['lotion',/护肤|洗护|美容|个护|清洁/],
  ['shield',/金融保险|车险|医疗险|意外险|寿险|保险/],
  ['milk',/奶粉|奶瓶|早教/],
  ['lamp',/灯具|学习用品|文具/],
  ['bed',/家纺|酒店/],
  ['shoe',/鞋靴|运动鞋/],
  ['oven',/烘焙|烤箱/],
  ['juice',/饮品|饮料|果汁/],
  ['repair',/维修|装修|家政|养车/],
  ['tea',/奶茶|果茶/],
  ['pie',/统计|报表/],
  ['jar',/钱罐|储蓄/],
  ['duo',/双人|家庭账本|亲子/],
  ['toast',/早饭|早餐|面包/],
  ['rice',/午餐|午饭|便当/],
  ['moon',/晚餐|晚饭/],
  ['apple',/水果|果蔬/],
  ['cake',/甜|零食|蛋糕/],
  ['cup',/咖啡|茶|酒吧/],
  ['bowl',/餐|吃|饭|饮食|美食|食品/],
  ['fuel',/加油|油费/],
  ['train',/公交|地铁|火车/],
  ['plane',/机票|旅游|旅行|飞机/],
  ['car',/交通|出行|车|停车/],
  ['bag',/购物|日用|买/],
  ['phone',/手机|话费|通讯|会员|数码|通信|订阅/],
  ['key',/租|物业/],
  ['drop',/水电燃气|水费/],
  ['sofa',/家具|装修|家居/],
  ['home',/住|房|居家/],
  ['game',/游戏|玩具/],
  ['ball',/运动|球类/],
  ['care',/医|看病|健康|体检/],
  ['letter',/红包|礼金/],
  ['gift',/礼物|人情|礼品|社交/],
  ['book',/学习|书籍|教育|课程/],
  ['paw',/宠物|猫|狗|萌宠/],
  ['baby',/孩子|育儿|宝宝/],
  ['coin',/工资|薪|奖金|加班/],
  ['wallet',/收入|退款|存款/],
  ['chart',/理财|利息|分红|基金|投资/],
  ['briefcase',/兼职|工作|副业|办公/],
  ['leaf',/花园|花草|绿植/],
  ['heart',/爱|父母|孝敬|家庭|恋爱|聚会/],
  ['tag',/待分类/],
  ['more',/其他/],
];
const { forIcon } = require('./accents');
const { canonical, expenses, incomes, couple } = require('./catalog');
const ids = [...new Set(groups.map(([id]) => id))];
const url = id => '/assets/categories/' + (ids.includes(id) ? id : 'tag') + '.svg';
// Keep related symbols together in the six-column picker.
const order = [
  'bowl toast rice moon takeout pot',
  'cup tea juice water apple cake',
  'skewer basket oven bottle bag handbag',
  'shirt shoe lotion lipstick beauty scissors',
  'subway bullet train bus taxi car',
  'bike fuel charge plane luggage ticket',
  'home key drop flame sofa bed',
  'repair broom washer sun parcel lamp',
  'spark code cloud wifi phone tv',
  'book hat briefcase headset camera movie',
  'game dumbbell mountain glove spa ball',
  'care pill stetho bandage tooth shield',
  'gift letter clink heart baby duo',
  'coin trophy wallet bank swap receipt',
  'chart jar pie star paw leaf',
  'milk tag more',
].join(' ').split(' ');
const labels = {
  bowl:'餐饮', toast:'早餐', rice:'午餐', moon:'晚餐', takeout:'外卖', pot:'厨具',
  cup:'咖啡', tea:'奶茶', juice:'饮料', water:'饮水', apple:'水果', cake:'零食',
  skewer:'夜宵', basket:'食材', oven:'烘焙', bottle:'酒水', bag:'购物', handbag:'包包',
  shirt:'鞋服', shoe:'鞋靴', lotion:'护肤', lipstick:'彩妆', beauty:'美容仪', scissors:'理发',
  subway:'地铁', bullet:'高铁', train:'火车', bus:'大巴', taxi:'打车', car:'出行',
  bike:'单车', fuel:'加油', charge:'电费', plane:'飞机', luggage:'旅行', ticket:'票券',
  home:'住房', key:'房租', drop:'水费', flame:'燃气', sofa:'家具', bed:'住宿',
  repair:'维修', broom:'保洁', washer:'洗衣', sun:'日常', parcel:'快递', lamp:'灯具',
  spark:'AI会员', code:'API', cloud:'云盘', wifi:'网络', phone:'数码', tv:'电器',
  book:'书籍', hat:'网课', briefcase:'工作', headset:'音乐', camera:'摄影', movie:'电影',
  game:'游戏', dumbbell:'健身', mountain:'攀岩', glove:'拳击', spa:'休闲', ball:'运动',
  care:'医疗', pill:'药品', stetho:'问诊', bandage:'治疗', tooth:'牙科', shield:'保险',
  gift:'礼物', letter:'红包', clink:'请客', heart:'亲密', baby:'育儿', duo:'双人',
  coin:'工资', trophy:'奖金', wallet:'钱包', bank:'银行', swap:'周转', receipt:'报销',
  chart:'投资', jar:'钱罐', pie:'统计', star:'收藏', paw:'宠物', leaf:'绿植',
  milk:'母婴', tag:'标签', more:'其他',
};
const palette = order.map(id => ({ id, src: url(id), label: labels[id] || id }));
const prefix = kind => kind === 'income' ? 'i:' : 'e:';
function initial(path = '') {
  const name = String(path || '').split(' / ').pop().trim();
  const letters = name.match(/[\p{L}\p{N}]\p{M}*/u);
  const first = letters?.[0] || name.match(/[\p{S}](?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{S})*/u)?.[0] || Array.from(name)[0];
  return first ? first.replace(/[a-z]/g, c => c.toUpperCase()) : '字';
}
function automatic(path, kind) {
  const [parent, sub] = path.split(' / ');
  const tree = kind === 'income' ? incomes : expenses;
  const group = kind === 'income' ? parent : canonical(parent);
  const match = groups.find(([, re]) => re.test(sub || parent));
  if (match) return match[0];
  if (couple[kind]?.[parent]?.includes?.(sub)) return groups.find(([, re]) => re.test(parent))?.[0] || 'wallet';
  if (!Array.isArray(tree[group]) || sub && !tree[group].includes(sub)) return path ? 'text' : 'tag';
  return groups.find(([, re]) => re.test(group))?.[0] || (kind === 'income' ? 'wallet' : 'tag');
}
function icon(path = '', kind, catalog) {
  const id = catalog?.icons?.[prefix(kind) + path];
  if (id === 'text' || ids.includes(id)) return id;
  return automatic(path, kind);
}
function letters(path, kind, catalog) {
  return 'text:' + tone(path, kind, catalog) + ':' + initial(path);
}
function picture(path = '', kind, catalog) {
  const id = icon(path, kind, catalog);
  if (id === 'text') return letters(path, kind, catalog);
  const [group, sub] = path.split(' / ');
  if (!sub) return url(id);
  const parent = canonical(group);
  const tree = kind === 'income' ? incomes : expenses;
  const code = kind === 'income' ? 'i:' : 'e:';
  if ((!Array.isArray(tree[parent]) || !tree[parent].includes(sub)) && !couple[kind]?.[group]?.includes?.(sub) ||
      catalog?.icons?.[code + path] || catalog?.icons?.[code + group]) return url(id);
  const family = tone(parent, kind);
  return family === forIcon(id) ? url(id) : '/assets/categories/' + family + '/' + id + '.svg';
}
function tone(path = '', kind = 'expense', catalog) {
  const main = path.split(' / ')[0];
  const chosen = icon(main, kind, catalog);
  if (chosen !== 'text') return forIcon(chosen);
  const original = automatic(main, kind);
  if (original !== 'text') return forIcon(original);
  let hash = 0;
  for (const c of main) hash = (hash * 31 + c.codePointAt(0)) >>> 0;
  return ['blue', 'rose', 'violet', 'mint', 'apricot', 'honey'][hash % 6];
}
function jarTone(paths, name, catalog) {
  if (!paths?.length) return tone(name, 'expense', catalog);
  const groups = new Set(paths.map(path => canonical(path.split(' / ')[0])));
  return groups.size === 1 ? tone(paths[0], 'expense', catalog) : 'slate';
}
module.exports = { icon, url, picture, palette, tone, jarTone, initial, letters };
