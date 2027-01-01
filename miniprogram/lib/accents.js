// Pictograms, jar water levels and chart swatches share a hue. The main
// interface uses theme.js so the same colors aren't applied to controls.
const tones = {
  apricot: { ink:'#96481c', base:'#fff1e5', fill:'#ffbd80', mark:'#ea8c45' },
  blue:    { ink:'#2a5496', base:'#ebf3ff', fill:'#99c3fe', mark:'#4f84de' },
  rose:    { ink:'#a23b58', base:'#fdecf1', fill:'#f6a2b9', mark:'#e06c8c' },
  violet:  { ink:'#5a439c', base:'#f1ecff', fill:'#c1acf9', mark:'#8b6bdb' },
  mint:    { ink:'#1e6b58', base:'#e7f7f2', fill:'#88d8c0', mark:'#3aa88b' },
  honey:   { ink:'#835612', base:'#fff5db', fill:'#f7cb67', mark:'#dca632' },
  slate:   { ink:'#46556c', base:'#eef2f6', fill:'#b8c6db', mark:'#7f91af' },
};
const families = {
  apricot:'bottle tea toast rice moon takeout basket apple cake cup bowl pot paw oven skewer juice water wallet',
  blue:'taxi bike charge subway bullet train bus fuel car plane luggage phone wifi headset pie swap',
  rose:'lotion lipstick scissors shirt shoe bag handbag beauty tv heart gift letter clink baby duo',
  violet:'home key drop flame sofa bed repair broom book hat lamp leaf shield spark code cloud receipt',
  mint:'sun washer care pill tooth stetho bandage chart bank',
  honey:'coin trophy jar movie game ball dumbbell mountain glove spa star ticket camera milk',
  slate:'tag more briefcase parcel',
};
const icons = new Map();
for (const [tone, names] of Object.entries(families)) {
  for (const id of names.split(' ')) icons.set(id, tone);
}
const forIcon = id => icons.get(id) || 'slate';
module.exports = { tones, forIcon };
