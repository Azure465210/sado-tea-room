// Minimal PNG reading and writing for the simulated participant (no dependencies; only what a browser screenshot needs:
// 8-bit RGB or RGBA, not interlaced). Pictures are kept as { width, height, data } with data = RGBA bytes.
const zlib = require('zlib');

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function decode(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  let pos = 8,
    width = 0,
    height = 0,
    depth = 0,
    type = 0,
    interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos),
      name = buf.toString('latin1', pos + 4, pos + 8),
      body = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      type = body[9];
      interlace = body[12];
    } else if (name === 'IDAT') idat.push(body);
    else if (name === 'IEND') break;
    pos += 12 + len;
  }
  if (depth !== 8 || (type !== 2 && type !== 6) || interlace) throw new Error(`unsupported PNG (depth ${depth}, colour type ${type}, interlace ${interlace})`);
  const bpp = type === 6 ? 4 : 3,
    stride = width * bpp,
    raw = zlib.inflateSync(Buffer.concat(idat)),
    data = Buffer.alloc(width * height * 4),
    cur = Buffer.alloc(stride),
    prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const off = y * (stride + 1),
      filter = raw[off];
    for (let x = 0; x < stride; x++) {
      const v = raw[off + 1 + x],
        a = x >= bpp ? cur[x - bpp] : 0,
        b = prev[x],
        c = x >= bpp ? prev[x - bpp] : 0;
      let r;
      if (filter === 0) r = v;
      else if (filter === 1) r = v + a;
      else if (filter === 2) r = v + b;
      else if (filter === 3) r = v + ((a + b) >> 1);
      else {
        const p = a + b - c,
          pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      cur[x] = r & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4,
        s = x * bpp;
      data[o] = cur[s];
      data[o + 1] = cur[s + 1];
      data[o + 2] = cur[s + 2];
      data[o + 3] = bpp === 4 ? cur[s + 3] : 255;
    }
    cur.copy(prev);
  }
  return { width, height, data };
}

function encode(img) {
  const { width, height, data } = img,
    stride = width * 3,
    raw = Buffer.alloc((stride + 1) * height),
    line = Buffer.alloc(stride),
    prev = Buffer.alloc(stride),
    tries = [0, 1, 2, 4].map(() => Buffer.alloc(stride));
  // each row is stored with the filter (none, sub, up or Paeth) that gives the smallest sum of absolute values
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      line[x * 3] = data[s];
      line[x * 3 + 1] = data[s + 1];
      line[x * 3 + 2] = data[s + 2];
    }
    const sums = [0, 0, 0, 0];
    for (let x = 0; x < stride; x++) {
      const v = line[x],
        a = x >= 3 ? line[x - 3] : 0,
        b = prev[x],
        c = x >= 3 ? prev[x - 3] : 0,
        p = a + b - c,
        pa = Math.abs(p - a),
        pb = Math.abs(p - b),
        pc = Math.abs(p - c),
        f = [v, (v - a) & 0xff, (v - b) & 0xff, (v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff];
      for (let k = 0; k < 4; k++) {
        tries[k][x] = f[k];
        sums[k] += f[k] < 128 ? f[k] : 256 - f[k];
      }
    }
    let best = 0;
    for (let k = 1; k < 4; k++) if (sums[k] < sums[best]) best = k;
    const off = y * (stride + 1);
    raw[off] = [0, 1, 2, 4][best];
    tries[best].copy(raw, off + 1);
    line.copy(prev);
  }
  const chunk = (name, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(name, 4, 'latin1');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

// box-filter reduction to at most maxW x maxH (never enlarges); returns the picture and the scale used
function fit(img, maxW, maxH) {
  const scale = Math.min(1, maxW / img.width, maxH ? maxH / img.height : 1);
  if (scale >= 0.999) return { img, scale: 1 };
  const w = Math.max(1, Math.round(img.width * scale)),
    h = Math.max(1, Math.round(img.height * scale)),
    out = Buffer.alloc(w * h * 4),
    src = img.data;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * img.height) / h),
      y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * img.width) / w),
        x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / w));
      let r = 0,
        g = 0,
        b = 0,
        n = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const s = (yy * img.width + xx) * 4;
          r += src[s];
          g += src[s + 1];
          b += src[s + 2];
          n++;
        }
      const o = (y * w + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { img: { width: w, height: h, data: out }, scale };
}

function setPx(img, x, y, rgb, alpha = 1) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const o = (y * img.width + x) * 4;
  for (let k = 0; k < 3; k++) img.data[o + k] = Math.round(img.data[o + k] * (1 - alpha) + rgb[k] * alpha);
}
// a ring with a centre dot and a white edge: where the participant clicked or tapped
function drawMarker(img, cx, cy, radius = 16, rgb = [226, 28, 68]) {
  const r2 = radius + 3;
  for (let y = -r2; y <= r2; y++)
    for (let x = -r2; x <= r2; x++) {
      const d = Math.hypot(x, y);
      if (d <= 3.2) setPx(img, cx + x, cy + y, rgb);
      else if (d <= 4.6) setPx(img, cx + x, cy + y, [255, 255, 255]);
      else if (Math.abs(d - radius) <= 1.6) setPx(img, cx + x, cy + y, rgb);
      else if (Math.abs(d - radius) <= 2.9) setPx(img, cx + x, cy + y, [255, 255, 255], 0.9);
    }
}
// a line with a white edge (the path of a drag or of a whisking stroke)
function drawLine(img, x0, y0, x1, y1, rgb = [226, 28, 68]) {
  const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (const [w, c] of [
    [2.5, [255, 255, 255]],
    [1.2, rgb],
  ])
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n,
        y = y0 + ((y1 - y0) * i) / n;
      for (let dy = -Math.ceil(w); dy <= Math.ceil(w); dy++) for (let dx = -Math.ceil(w); dx <= Math.ceil(w); dx++) if (Math.hypot(dx, dy) <= w) setPx(img, x + dx, y + dy, c);
    }
}
function drawRect(img, x, y, w, h, rgb = [226, 28, 68]) {
  for (let t = 0; t < 2; t++) {
    for (let i = 0; i <= w; i++) {
      setPx(img, x + i, y + t, rgb);
      setPx(img, x + i, y + h - t, rgb);
    }
    for (let i = 0; i <= h; i++) {
      setPx(img, x + t, y + i, rgb);
      setPx(img, x + w - t, y + i, rgb);
    }
  }
}
function crop(img, x, y, w, h) {
  x = Math.max(0, Math.round(x));
  y = Math.max(0, Math.round(y));
  w = Math.min(img.width - x, Math.round(w));
  h = Math.min(img.height - y, Math.round(h));
  if (w <= 0 || h <= 0) return { width: 0, height: 0, data: Buffer.alloc(0) };
  const out = Buffer.alloc(w * h * 4);
  for (let yy = 0; yy < h; yy++) img.data.copy(out, yy * w * 4, ((y + yy) * img.width + x) * 4, ((y + yy) * img.width + x + w) * 4);
  return { width: w, height: h, data: out };
}

// ---- colour measures (WCAG 2 relative luminance and contrast) ----
const lin = (c) => {
  c /= 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const luminance = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

// The colours actually drawn in a text's rectangle: the background is what most pixels show, the text is the small group
// of pixels furthest from it. Returns both and their contrast ratio, or null when the rectangle shows no second colour.
function textContrast(img, rect) {
  const c = crop(img, rect.x, rect.y, rect.width, rect.height);
  const n = c.width * c.height;
  if (n < 24) return null;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = luminance(c.data[i * 4], c.data[i * 4 + 1], c.data[i * 4 + 2]);
  const sorted = Float32Array.from(lum).sort();
  const q = (p) => sorted[Math.min(n - 1, Math.max(0, Math.round(p * (n - 1))))];
  const median = q(0.5),
    lo = q(0.01),
    hi = q(0.99);
  const textIsDark = median - lo >= hi - median;
  // text pixels: the darkest (or lightest) 1 % ; background: the pixels on the other side of the median, where a varying
  // background (a 3D scene behind a see-through panel) is closest to the text
  const text = textIsDark ? lo : hi,
    nearBg = textIsDark ? q(0.3) : q(0.7),
    farBg = textIsDark ? q(0.9) : q(0.1);
  if (Math.abs(median - text) < 0.004) return null;
  const mean = (pick) => {
    let r = 0,
      g = 0,
      b = 0,
      k = 0;
    for (let i = 0; i < n; i++)
      if (pick(lum[i])) {
        r += c.data[i * 4];
        g += c.data[i * 4 + 1];
        b += c.data[i * 4 + 2];
        k++;
      }
    return k ? [Math.round(r / k), Math.round(g / k), Math.round(b / k)] : null;
  };
  return {
    ratio: Math.round(contrast(text, median) * 100) / 100,
    worst: Math.round(contrast(text, nearBg) * 100) / 100,
    best: Math.round(contrast(text, farBg) * 100) / 100,
    textRgb: mean((l) => (textIsDark ? l <= lo + 1e-6 : l >= hi - 1e-6)),
    backgroundRgb: mean((l) => Math.abs(l - median) < 0.02),
    textIsDark,
  };
}

// centre of the largest group of pixels for which test(r, g, b) is true, searched on a coarse grid; null when too few match
function findColour(img, test, region, step = 2, allow = null) {
  const x0 = Math.max(0, Math.round(region ? region.x : 0)),
    y0 = Math.max(0, Math.round(region ? region.y : 0)),
    x1 = Math.min(img.width, Math.round(region ? region.x + region.width : img.width)),
    y1 = Math.min(img.height, Math.round(region ? region.y + region.height : img.height));
  const gw = Math.ceil((x1 - x0) / step),
    gh = Math.ceil((y1 - y0) / step),
    mask = new Uint8Array(gw * gh);
  let any = 0;
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      const o = ((y0 + gy * step) * img.width + x0 + gx * step) * 4;
      // `allow` leaves out parts of the picture (those that lie under a panel)
      if (test(img.data[o], img.data[o + 1], img.data[o + 2]) && (!allow || allow(x0 + gx * step, y0 + gy * step))) {
        mask[gy * gw + gx] = 1;
        any++;
      }
    }
  if (any < 12) return null;
  // connected groups (4-neighbours), keep the largest
  let best = null;
  const stack = [];
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 1) continue;
    let n = 0,
      sx = 0,
      sy = 0,
      minX = gw,
      maxX = 0,
      minY = gh,
      maxY = 0;
    stack.push(i);
    mask[i] = 2;
    while (stack.length) {
      const j = stack.pop(),
        x = j % gw,
        y = (j / gw) | 0;
      n++;
      sx += x;
      sy += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && mask[j - 1] === 1) (mask[j - 1] = 2), stack.push(j - 1);
      if (x < gw - 1 && mask[j + 1] === 1) (mask[j + 1] = 2), stack.push(j + 1);
      if (y > 0 && mask[j - gw] === 1) (mask[j - gw] = 2), stack.push(j - gw);
      if (y < gh - 1 && mask[j + gw] === 1) (mask[j + gw] = 2), stack.push(j + gw);
    }
    if (!best || n > best.n) best = { n, x: x0 + (sx / n) * step, y: y0 + (sy / n) * step, left: x0 + minX * step, top: y0 + minY * step, width: (maxX - minX + 1) * step, height: (maxY - minY + 1) * step };
  }
  return best && best.n >= 12 ? best : null;
}

// share of pixels that differ between two pictures of the same size inside a rectangle (is the picture moving?)
function changedShare(a, b, region, tolerance = 14, step = 4) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return null;
  const x0 = Math.max(0, Math.round(region.x)),
    y0 = Math.max(0, Math.round(region.y)),
    x1 = Math.min(a.width, Math.round(region.x + region.width)),
    y1 = Math.min(a.height, Math.round(region.y + region.height));
  let n = 0,
    d = 0;
  for (let y = y0; y < y1; y += step)
    for (let x = x0; x < x1; x += step) {
      const o = (y * a.width + x) * 4;
      n++;
      if (Math.abs(a.data[o] - b.data[o]) + Math.abs(a.data[o + 1] - b.data[o + 1]) + Math.abs(a.data[o + 2] - b.data[o + 2]) > tolerance * 3) d++;
    }
  return n ? d / n : null;
}

module.exports = { decode, encode, fit, drawMarker, drawLine, drawRect, crop, luminance, contrast, textContrast, findColour, changedShare };
