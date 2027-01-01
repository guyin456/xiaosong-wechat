const theme = require('./theme');
const { tones } = require('./accents');
const { cash } = require('./ledger-view');
const full = Math.PI * 2;
const paletteOrder = ['blue', 'apricot', 'mint', 'violet', 'teal', 'rose', 'indigo', 'honey', 'coral', 'amber', 'slate'];

function colorFor(tone, index) {
  const name = tone && tones[tone] ? tone : paletteOrder[index % paletteOrder.length];
  return tones[name].mark;
}

function buildSlices(rawItems) {
  const positive = (rawItems || []).filter(x => x && x.cents > 0);
  const total = positive.reduce((n, x) => n + x.cents, 0);
  if (!total) return { total: 0, totalText: '', slices: [] };
  const sorted = positive.slice().sort((a, b) => b.cents - a.cents);
  let items = sorted;
  if (sorted.length > 6) {
    const head = sorted.slice(0, 5);
    const restCents = sorted.slice(5).reduce((n, x) => n + x.cents, 0);
    items = [...head, { name: '其他', cents: restCents, tone: 'slate' }];
  }
  let offset = 0;
  const slices = items.map((item, idx) => {
    const start = offset / total;
    offset += item.cents;
    const pct = item.cents * 100 / total;
    return {
      name: item.name,
      cents: item.cents,
      value: cash(item.cents),
      color: colorFor(item.tone, idx),
      start,
      end: offset / total,
      share: pct < 0.1 ? '<0.1%' : Number(pct.toFixed(1)) + '%',
    };
  });
  return { total, totalText: cash(total), slices };
}

function draw(node, size, ratio, slices, title, subtitle) {
  if (!node || !size || !slices?.length) return;
  const width = Math.round(size * ratio);
  node.width = node.height = width;
  const ctx = node.getContext('2d');
  ctx.clearRect(0, 0, width, width);
  const r = width / 2;
  for (const s of slices) {
    const gap = slices.length === 1 ? 0 : Math.min(0.015, (s.end - s.start) * full * 0.1);
    const start = full * s.start - Math.PI / 2 + gap;
    const end = full * s.end - Math.PI / 2 - gap;
    ctx.beginPath();
    ctx.arc(r, r, r * 0.96, start, end);
    ctx.arc(r, r, r * 0.56, end, start, true);
    ctx.closePath();
    ctx.fillStyle = s.color;
    ctx.fill();
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = theme.deep;
  ctx.font = '600 ' + Math.round(width * 0.108) + 'px sans-serif';
  ctx.fillText(title || '资产占比', r, r * 0.89);
  ctx.font = Math.round(width * 0.082) + 'px sans-serif';
  ctx.fillStyle = theme.muted;
  ctx.fillText(subtitle || (slices.length + ' 项'), r, r * 1.15);
}

module.exports = { buildSlices, draw };
