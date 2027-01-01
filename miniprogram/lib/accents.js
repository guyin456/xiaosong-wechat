// Pictograms, jar water levels and chart swatches share a hue. The main
// interface uses theme.js so the same colors aren't applied to controls.
const tones = {
  apricot: { ink:'#964316', base:'#fff0e2', fill:'#ffb774', mark:'#eb883c' },
  coral:   { ink:'#9e382b', base:'#ffece9', fill:'#ff9f92', mark:'#e4695a' },
  rose:    { ink:'#9f345b', base:'#fdebf2', fill:'#f69dbc', mark:'#df6490' },
  violet:  { ink:'#583f9e', base:'#f1ecff', fill:'#bfa8fa', mark:'#8867df' },
  indigo:  { ink:'#2e4694', base:'#ecefff', fill:'#9db0fc', mark:'#546ddd' },
  blue:    { ink:'#1d5998', base:'#e8f4ff', fill:'#8dc6ff', mark:'#3e8ee4' },
  teal:    { ink:'#14656f', base:'#e5f7f9', fill:'#7ed2dd', mark:'#2ba2b1' },
  mint:    { ink:'#1b6b4f', base:'#e6f8f0', fill:'#82d8b8', mark:'#34a97f' },
  amber:   { ink:'#7c4d1c', base:'#faf0e4', fill:'#e1b282', mark:'#bd7c40' },
  honey:   { ink:'#85580d', base:'#fff6d8', fill:'#f8cc5a', mark:'#dda525' },
  slate:   { ink:'#46556c', base:'#eef2f6', fill:'#b8c6da', mark:'#7f91af' },
};
const families = {
  apricot: 'bowl rice pot oven bus jar wallet',
  coral:   'takeout skewer tea flame bag clink glove',
  rose:    'heart cake gift lipstick letter milk baby duo',
  violet:  'home spark code beauty hat movie receipt',
  indigo:  'moon shirt phone bullet game camera shoe',
  blue:    'car plane water drop tv cloud wifi swap pie',
  teal:    'juice bike lotion washer spa luggage headset',
  mint:    'basket apple sun subway broom care pill stetho bandage leaf chart bank',
  amber:   'cup handbag sofa book parcel paw briefcase bottle',
  honey:   'toast key taxi charge coin trophy star ticket dumbbell mountain',
  slate:   'train fuel repair scissors tooth shield bed lamp ball fuel tag more',
};
const icons = new Map();
for (const [tone, names] of Object.entries(families)) {
  for (const id of names.split(' ')) icons.set(id, tone);
}
const forIcon = id => icons.get(id) || 'slate';
module.exports = { tones, forIcon };
