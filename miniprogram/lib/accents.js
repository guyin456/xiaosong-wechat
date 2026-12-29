// Pictograms, jar water levels and chart swatches share a hue. The main
// interface uses theme.js so the same colors aren't applied to controls.
const tones = {
  apricot: { ink:'#924921', base:'#fff0e2', fill:'#ffbf82', mark:'#eb914d' },
  blue:    { ink:'#305895', base:'#eaf2ff', fill:'#9dc4fd', mark:'#568ae0' },
  rose:    { ink:'#9f3e57', base:'#feeaf0', fill:'#f6a4b8', mark:'#e0708d' },
  violet:  { ink:'#5d489c', base:'#f1edff', fill:'#c1aff8', mark:'#9172dc' },
  honey:   { ink:'#805615', base:'#fff5d9', fill:'#f7cd6e', mark:'#dbac3e' },
  slate:   { ink:'#47566e', base:'#eef1f6', fill:'#bac7db', mark:'#8293b2' },
};
const families = {
  apricot:'bottle tea toast rice moon takeout basket apple cake cup bowl pot paw oven skewer juice',
  blue:'taxi bike charge train fuel car plane luggage phone wifi headset pie',
  rose:'lotion lipstick scissors shirt shoe bag heart gift letter baby duo care pill tooth',
  violet:'home key drop sofa bed repair book hat lamp leaf shield chart',
  honey:'coin wallet jar movie game ball star ticket camera milk',
  slate:'tag more briefcase parcel',
};
const icons = new Map();
for (const [tone, names] of Object.entries(families)) {
  for (const id of names.split(' ')) icons.set(id, tone);
}
const forIcon = id => icons.get(id) || 'slate';
module.exports = { tones, forIcon };
