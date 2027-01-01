// Keep only one row open, including across separate asset groups.
let active;
function closeSwipe() {
  if (!active) return false;
  const row = active;
  active = null;
  row.close();
  return true;
}
function release(row) { if (active === row) active = null; }
function claim(row) {
  if (active !== row) closeSwipe();
  active = row;
}
module.exports = {claim,release,closeSwipe};
