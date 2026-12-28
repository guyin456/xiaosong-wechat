// Match imported labels by their most specific name before using the parent.
const groups = [
  ['toast',/早饭|早餐|面包/],['rice',/午餐|午饭|便当/],['moon',/晚餐|晚饭|夜宵/],
  ['takeout',/外卖|美团|饿了么/],['basket',/买菜|蔬菜|超市|菜场/],['apple',/水果|果蔬/],
  ['cake',/甜|零食|蛋糕/],['cup',/咖啡|茶|饮品|饮料|酒吧/],['bowl',/餐|吃|饭|饮食|美食|食品/],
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
const ids = groups.map(([id]) => id);
const url = id => '/assets/categories/' + (ids.includes(id) ? id : 'tag') + '.svg';
const palette = ids.map(id => ({id,src:url(id)}));
function icon(path = '', kind, catalog) {
  const code = kind === 'income' ? 'i:' : 'e:';
  const [group,sub] = path.split(' / ');
  for (const name of [sub,group]) {
    if (!name) continue;
    const choice = catalog?.icons?.[code + (name === sub ? path : group)];
    if (ids.includes(choice)) return choice;
    const matched = groups.find(([,pattern]) => pattern.test(name));
    if (matched) return matched[0];
  }
  return kind === 'income' ? 'wallet' : 'tag';
}
const picture = (path,kind,catalog) => url(icon(path,kind,catalog));
module.exports = {icon,url,picture,palette};
