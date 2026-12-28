const { pairs, ranges } = require('./charset');
function fourByte(pointer) {
  let low = 0,
    high = ranges.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (ranges[mid][0] <= pointer) low = mid;
    else high = mid;
  }
  const [start, cp] = ranges[low];
  return cp < 0 ? '\ufffd' : String.fromCodePoint(cp + pointer - start);
}
function decodeGb18030(bytes) {
  const text = [];
  for (let i = 0; i < bytes.length; i++) {
    const first = bytes[i];
    if (first < 0x80) {
      text.push(String.fromCharCode(first));
      continue;
    }
    if (first === 0x80) {
      text.push('€');
      continue;
    }
    const b = bytes[i + 1],
      c = bytes[i + 2],
      d = bytes[i + 3];
    if (first >= 0x81 && first <= 0xfe) {
      if (b >= 0x30 && b <= 0x39 && c >= 0x81 && c <= 0xfe && d >= 0x30 && d <= 0x39) {
        text.push(fourByte((((first - 0x81) * 10 + b - 0x30) * 126 + c - 0x81) * 10 + d - 0x30));
        i += 3;
        continue;
      }
      if (b >= 0x40 && b !== 0x7f && b <= 0xfe) {
        text.push(pairs[(first - 0x81) * 190 + b - (b < 0x7f ? 0x40 : 0x41)]);
        i++;
        continue;
      }
    }
    text.push('\ufffd');
  }
  return text.join('');
}
module.exports = { decodeGb18030 };
