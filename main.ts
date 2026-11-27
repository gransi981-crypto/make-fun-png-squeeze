// png-squeeze entry: a lossless PNG re-encoder that writes every screenshot as
// small as it can. Pipeline, all written from scratch for this competition:
//   1. decode the stored RGBA input PNG (zlib inflate + unfilter)
//   2. analyse the pixels (distinct colours, grey-ness, alpha range)
//   3. pick the smallest colour type that stays exact: palette (<=256 colours),
//      grey, grey+alpha, RGB, or RGBA
//   4. choose a filter per scanline by minimum sum of absolute filtered bytes
//   5. deflate at level 9 and keep the smallest of two zlib strategies
// Deterministic: no clock, no randomness, no environment reads; every choice is
// a fixed function of the input pixels, so two runs write identical bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync, constants as zlibConstants } from 'node:zlib';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---- CRC-32 (PNG polynomial), table built at runtime from the polynomial ----
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}

// ---- PNG decode: stored RGBA input, any filter type, bit depth 8 ----
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(bytes) {
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
    throw new Error('not a PNG');
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos + 8 <= bytes.length) {
    const len = bytes.readUInt32BE(pos);
    const type = bytes.toString('ascii', pos + 4, pos + 8);
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error('bit depth is not 8');
      colorType = data[9];
      if (data[12] !== 0) throw new Error('interlaced input');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (colorType !== 6) throw new Error('input colour type is not RGBA');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(width * height * 4);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const row = y * stride;
    const up = row - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src++];
      const a = x >= 4 ? rgba[row + x - 4] : 0;
      const b = y > 0 ? rgba[up + x] : 0;
      const c = x >= 4 && y > 0 ? rgba[up + x - 4] : 0;
      let r;
      if (filter === 0) r = v;
      else if (filter === 1) r = v + a;
      else if (filter === 2) r = v + b;
      else if (filter === 3) r = v + ((a + b) >> 1);
      else r = v + paeth(a, b, c);
      rgba[row + x] = r & 0xff;
    }
  }
  return { width, height, rgba };
}

// ---- Analysis: distinct colours (capped), grey, alpha shape ----
function analyse(rgba, width, height) {
  const counts = new Map();
  let grey = true;
  let allOpaque = true;
  let binaryAlpha = true;
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];
    if (r !== g || g !== b) grey = false;
    if (a !== 255) allOpaque = false;
    if (a !== 0 && a !== 255) binaryAlpha = false;
    if (counts.size <= 256) {
      const key = (r << 24) | (g << 16) | (b << 8) | a;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return { counts, grey, allOpaque, binaryAlpha, palette: counts.size <= 256 };
}

// ---- Repack pixels into the chosen colour type's sample bytes ----
function repack(rgba, width, height, mode, paletteIndex) {
  const n = width * height;
  if (mode === 'palette') {
    const out = Buffer.alloc(n);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      out[i] = paletteIndex.get((rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3]);
    }
    return { data: out, bpp: 1 };
  }
  if (mode === 'grey') {
    const out = Buffer.alloc(n);
    for (let i = 0; i < n; i++) out[i] = rgba[i * 4];
    return { data: out, bpp: 1 };
  }
  if (mode === 'greyalpha') {
    const out = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) {
      out[i * 2] = rgba[i * 4];
      out[i * 2 + 1] = rgba[i * 4 + 3];
    }
    return { data: out, bpp: 2 };
  }
  if (mode === 'rgb') {
    const out = Buffer.alloc(n * 3);
    for (let i = 0; i < n; i++) {
      out[i * 3] = rgba[i * 4];
      out[i * 3 + 1] = rgba[i * 4 + 1];
      out[i * 3 + 2] = rgba[i * 4 + 2];
    }
    return { data: out, bpp: 3 };
  }
  return { data: Buffer.from(rgba), bpp: 4 };
}

// ---- Filtering: one filter for every row (strategy 'none'|'sub'|'up'|'avg'|'paeth'),
// or 'adaptive', which picks per row the filter with the smallest sum of
// absolute filtered byte values (bytes read as signed). ----
const FILTERS = { none: 0, sub: 1, up: 2, avg: 3, paeth: 4 };

function filterRowInto(out, opos, data, src, up, stride, bpp, f) {
  for (let x = 0; x < stride; x++) {
    const v = data[src + x];
    const a = x >= bpp ? data[src + x - bpp] : 0;
    const b = up >= 0 ? data[up + x] : 0;
    const c = x >= bpp && up >= 0 ? data[up + x - bpp] : 0;
    let fv;
    if (f === 0) fv = v;
    else if (f === 1) fv = v - a;
    else if (f === 2) fv = v - b;
    else if (f === 3) fv = v - ((a + b) >> 1);
    else fv = v - paeth(a, b, c);
    out[opos + 1 + x] = fv & 0xff;
  }
}

function filterRows(data, width, height, bpp, strategy) {
  const stride = width * bpp;
  const out = Buffer.alloc(height * (stride + 1));
  const row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const src = y * stride;
    const up = y > 0 ? src - stride : -1;
    let f;
    if (strategy !== 'adaptive') {
      f = FILTERS[strategy];
      out[y * (stride + 1)] = f;
      filterRowInto(out, y * (stride + 1), data, src, up, stride, bpp, f);
      continue;
    }
    let bestFilter = 0;
    let bestScore = Infinity;
    let best = null;
    for (let cand = 0; cand < 5; cand++) {
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const v = data[src + x];
        const a = x >= bpp ? data[src + x - bpp] : 0;
        const b = up >= 0 ? data[up + x] : 0;
        const c = x >= bpp && up >= 0 ? data[up + x - bpp] : 0;
        let fv;
        if (cand === 0) fv = v;
        else if (cand === 1) fv = v - a;
        else if (cand === 2) fv = v - b;
        else if (cand === 3) fv = v - ((a + b) >> 1);
        else fv = v - paeth(a, b, c);
        row[x] = fv & 0xff;
        score += Math.abs((fv << 24) >> 24);
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = cand;
        best = Buffer.from(row);
      }
    }
    out[y * (stride + 1)] = bestFilter;
    best.copy(out, y * (stride + 1) + 1);
  }
  return out;
}

// ---- Encode one image: choose colour type, then search (palette order x filter
// strategy) by actual deflate size and keep the smallest. All choices are fixed
// functions of the input, so two runs write identical bytes. ----
function buildPalette(entries, order) {
  const sorted = [...entries];
  if (order === 'freq') sorted.sort((x, y) => y[1] - x[1] || x[0] - y[0]);
  else if (order === 'chain') {
    // Greedy nearest-neighbour walk over colours (by RGB distance), starting
    // from the most frequent colour: neighbours in the image then tend to sit
    // near each other in index, so filters see small deltas at boundaries.
    const byFreq = [...entries].sort((x, y) => y[1] - x[1] || x[0] - y[0]);
    const rest = byFreq.slice(1);
    sorted.length = 0;
    sorted.push(byFreq[0]);
    let cur = byFreq[0][0];
    while (rest.length > 0) {
      const cr = (cur >>> 24) & 0xff;
      const cg = (cur >>> 16) & 0xff;
      const cb = (cur >>> 8) & 0xff;
      let bestIdx = 0;
      let bestD = Infinity;
      for (let i = 0; i < rest.length; i++) {
        const k = rest[i][0];
        const dr = ((k >>> 24) & 0xff) - cr;
        const dg = ((k >>> 16) & 0xff) - cg;
        const db = ((k >>> 8) & 0xff) - cb;
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
      const next = rest.splice(bestIdx, 1)[0];
      sorted.push(next);
      cur = next[0];
    }
  } else sorted.sort((x, y) => {
    const lx = 0.299 * ((x[0] >>> 24) & 0xff) + 0.587 * ((x[0] >>> 16) & 0xff) + 0.114 * ((x[0] >>> 8) & 0xff);
    const ly = 0.299 * ((y[0] >>> 24) & 0xff) + 0.587 * ((y[0] >>> 16) & 0xff) + 0.114 * ((y[0] >>> 8) & 0xff);
    return lx - ly || x[0] - y[0];
  });
  const palette = Buffer.alloc(sorted.length * 3);
  const paletteIndex = new Map();
  let lastOpaque = -1;
  const alphas = [];
  sorted.forEach(([key, _count], idx) => {
    palette[idx * 3] = (key >>> 24) & 0xff;
    palette[idx * 3 + 1] = (key >>> 16) & 0xff;
    palette[idx * 3 + 2] = (key >>> 8) & 0xff;
    paletteIndex.set(key, idx);
    const al = key & 0xff;
    alphas.push(al);
    if (al !== 255) lastOpaque = idx;
  });
  const trns = lastOpaque >= 0 ? Buffer.from(alphas.slice(0, lastOpaque + 1)) : null;
  return { palette, paletteIndex, trns };
}

function encodePng(rgba, width, height) {
  const a = analyse(rgba, width, height);
  let mode;
  let colorType;
  let paletteOrders = [null];
  if (a.palette) {
    mode = 'palette';
    colorType = 3;
    paletteOrders = ['freq', 'luma', 'chain'];
  } else if (a.grey && a.allOpaque) {
    mode = 'grey';
    colorType = 0;
  } else if (a.grey) {
    mode = 'greyalpha';
    colorType = 4;
  } else if (a.allOpaque) {
    mode = 'rgb';
    colorType = 2;
  } else {
    mode = 'rgba';
    colorType = 6;
  }
  const strategies = ['adaptive', 'paeth', 'up', 'sub', 'avg'];
  let best = null;
  for (const order of paletteOrders) {
    let palette = null;
    let paletteIndex = null;
    let trns = null;
    if (mode === 'palette') ({ palette, paletteIndex, trns } = buildPalette([...a.counts.entries()], order));
    const { data, bpp } = repack(rgba, width, height, mode, paletteIndex);
    for (const strategy of strategies) {
      const filtered = filterRows(data, width, height, bpp, strategy);
      const compressed = deflateSync(filtered, { level: 9, memLevel: 9 });
      const total = compressed.length + (palette ? palette.length : 0) + (trns ? trns.length : 0);
      if (!best || total < best.total) {
        best = { total, compressed, palette, trns, filtered };
      }
    }
  }
  // Try three deflate settings on the winner, keep the smallest.
  const tries = [
    deflateSync(best.filtered, { level: 9, memLevel: 9 }),
    deflateSync(best.filtered, { level: 9, memLevel: 9, strategy: zlibConstants.Z_FILTERED }),
    deflateSync(best.filtered, { level: 9, memLevel: 8 }),
  ];
  let compressed = best.compressed;
  for (const t of tries) if (t.length < compressed.length) compressed = t;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (best.palette) parts.push(chunk('PLTE', best.palette));
  if (best.trns) parts.push(chunk('tRNS', best.trns));
  parts.push(chunk('IDAT', compressed));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

for (const id of readdirSync(I).sort()) {
  const image = decodePng(readFileSync(join(I, id, 'image.png')));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encodePng(image.rgba, image.width, image.height));
}
