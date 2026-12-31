// Reads a UPC-A / EAN-13 barcode out of a grey picture. Returns 13 digits (a UPC-A gets a 0 in front) or null.
// iPhones have no barcode reader for web pages, so this one does it.
const Barcode = (() => {
  const L = ['3211', '2221', '2122', '1411', '1132', '1231', '1114', '1312', '1213', '3112'].map(s => [...s].map(Number));      // widths of space, bar, space, bar
  const G = L.map(p => [...p].reverse());
  const FIRST = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

  function digit(r, i, codes) {        // four widths -> [digit, code set, error]
    const s = r[i] + r[i + 1] + r[i + 2] + r[i + 3]; let best = [-1, 0, 9];
    codes.forEach((set, c) => set.forEach((p, d) => {
      let e = 0; for (let k = 0; k < 4; k++) e += Math.abs(r[i + k] * 7 / s - p[k]);
      if (e < best[2]) best = [d, c, e];
    }));
    return best;
  }
  function decode(r, i) {              // r: widths of bars and spaces in turn, r[i] is the first bar
    let total = 0; for (let k = 0; k < 59; k++) total += r[i + k];
    const u = total / 95, one = k => r[i + k] > u * 0.35 && r[i + k] < u * 1.9;
    if ((i > 0 && r[i - 1] < u * 4) || (i + 59 < r.length && r[i + 59] < u * 4)) return null;            // needs white on both sides
    for (const k of [0, 1, 2, 27, 28, 29, 30, 31, 56, 57, 58]) if (!one(k)) return null;
    let code = '', kinds = '', err = 0;
    for (let n = 0; n < 12; n++) {
      const at = i + (n < 6 ? 3 : 8) + n * 4, w = (r[at] + r[at + 1] + r[at + 2] + r[at + 3]) / u; if (w < 5.8 || w > 8.2) return null;
      const [d, c, e] = digit(r, at, n < 6 ? [L, G] : [L]); if (e > 1.9) return null;
      code += d; err += e; if (n < 6) kinds += 'LG'[c];
    }
    const f = FIRST.indexOf(kinds); if (f < 0 || err > 13) return null;
    code = f + code; let s = 0; for (let k = 0; k < 13; k++) s += code[k] * (k % 2 ? 3 : 1);
    return s % 10 ? null : code;
  }
  function widths(a, n, half) {        // light/dark changes against the local average, placed between pixels
    const sum = new Float32Array(n + 1); for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + a[i];
    const out = [], v = i => { const p = Math.max(0, i - half), q = Math.min(n, i + half + 1); return a[i] - (sum[q] - sum[p]) / (q - p) + 4; };      // plain areas count as white
    let last = 0, dark = false, before = v(0);
    for (let i = 1; i < n; i++) {
      const now = v(i);
      if (now < 0 !== dark) { const x = i - now / (now - before || 1); out.push(x - last); last = x; dark = !dark; }
      before = now;
    }
    out.push(n - last); return out;    // starts with white
  }
  function line(a, n) {
    for (const half of [n >> 6, n >> 5, n >> 4]) {
      const r = widths(a, n, Math.max(4, half));
      for (const x of [r, r.length % 2 ? [...r].reverse() : [0, ...r].reverse()]) for (let i = 1; i + 59 <= x.length; i += 2) { const c = decode(x, i); if (c) return c; }
    }
    return null;
  }
  function read(rgba, w, h) {
    const grey = (x, y) => { const k = (y * w + x) * 4; return rgba[k] * 0.3 + rgba[k + 1] * 0.59 + rgba[k + 2] * 0.11; };
    const a = new Float32Array(Math.max(w, h)), votes = new Map();
    const STEPS = 24;
    for (let s = 0; s < STEPS; s++) for (const slope of [0, 0.12, -0.12]) for (const across of [true, false]) {
      const n = across ? w : h, m = across ? h : w, mid = m * (0.5 + (s % 2 ? 1 : -1) * Math.ceil(s / 2) / STEPS * 0.96);
      for (let i = 0; i < n; i++) {
        const j = Math.min(m - 2, Math.max(1, Math.round(mid + (i - n / 2) * slope)));
        a[i] = across ? (grey(i, j - 1) + grey(i, j) + grey(i, j + 1)) / 3 : (grey(j - 1, i) + grey(j, i) + grey(j + 1, i)) / 3;
      }
      const c = line(a, n); if (!c) continue;
      const k = (votes.get(c) || 0) + 1; votes.set(c, k); if (k === 2) return c;          // two lines have to agree
    }
    return null;
  }

  // ---------- Code 128: the barcode on a grading label, which holds the cert number ----------
  const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232').split(' ').map(s => [...s].map(Number));
  function symbol(r, i) {              // six widths -> the closest symbols. Bar + space pairs count most: blur fattens bars but not pairs.
    let s = 0; for (let k = 0; k < 6; k++) s += r[i + k]; const f = 11 / s;
    return C128.map((p, c) => {
      let e = 0; for (let k = 0; k < 5; k++) e += Math.abs((r[i + k] + r[i + k + 1]) * f - p[k] - p[k + 1]); for (let k = 0; k < 6; k++) e += 0.3 * Math.abs(r[i + k] * f - p[k]);
      return [c, e];
    }).sort((x, y) => x[1] - y[1]).slice(0, 5);
  }
  function digits128(r, i) {           // from the start symbol: the likeliest number whose check digit fits
    const first = symbol(r, i); if (!first.some(([c, e]) => c === 105 && e < 3.2)) return null;
    let unit = 0; for (let k = 0; k < 6; k++) unit += r[i + k]; unit /= 11;
    if (i && r[i - 1] < unit * 4) return null;
    const marks = []; let j = i + 6, end = -1;
    while (j + 6 < r.length && marks.length < 10) {
      let s = 0; for (let k = 0; k < 6; k++) s += r[j + k];
      if (marks.length > 3) {          // stop symbol: 2 3 3 1 1 1 2, then white
        let t = s + r[j + 6], e = 0; [2, 3, 3, 1, 1, 1, 2].forEach((p, k) => { e += Math.abs(r[j + k] * 13 / t - p); });
        if (e < 4.2 && (j + 7 >= r.length || r[j + 7] > unit * 4)) { end = j; break; }
      }
      if (Math.abs(s / unit - 11) > 1.6) return null; marks.push(symbol(r, j)); j += 6;
    }
    if (end < 0) return null;
    const out = [], n = marks.length - 1;
    (function go(k, text, sum, err, B) {
      if (k === n) { const c = marks[n].find(([c]) => c === sum % 103); if (c) out.push([text, err + c[1]]); return; }
      for (const [c, e] of marks[k]) {
        if (e > 5) continue; const s = sum + c * (k + 1);
        if (B) { if (c >= 16 && c <= 25) go(k + 1, text + (c - 16), s, err + e, true); }
        else if (c < 100) go(k + 1, text + String(c).padStart(2, '0'), s, err + e, false);
        else if (c === 100 && k >= n - 2) go(k + 1, text, s, err + e, true);        // switch for the last single digit
      }
    })(0, '', 105, 0, false);
    out.sort((x, y) => x[1] - y[1]); const best = out[0];
    return best && best[1] / marks.length < 2.6 && !(out[1] && out[1][1] - best[1] < 0.8) ? best[0] : null;
  }
  function cert(rgba, w, h) {
    const votes = new Map(), a = new Float32Array(w);
    for (let y = 2; y < h - 2; y += 2) for (const slope of [0, 0.02, -0.02]) {
      for (let x = 0; x < w; x++) { let s = 0; for (const d of [-1, 0, 1]) { const k = (Math.min(h - 1, Math.max(0, Math.round(y + d + (x - w / 2) * slope))) * w + x) * 4; s += rgba[k] * 0.3 + rgba[k + 1] * 0.59 + rgba[k + 2] * 0.11; } a[x] = s / 3; }
      for (const half of [w >> 7, w >> 6, w >> 5]) { const r = widths(a, w, Math.max(5, half)); for (let i = 1; i + 40 < r.length; i += 2) { const d = digits128(r, i); if (d && d.length >= 7 && d.length <= 10) { const n = (votes.get(d) || 0) + 1; votes.set(d, n); if (n >= 8 && votes.size === 1) return d; } } }
    }
    const v = [...votes].sort((x, y) => y[1] - x[1]); return v[0] && v[0][1] >= 3 && !(v[1] && v[1][1] * 2 > v[0][1]) ? v[0][0] : null;
  }
  return { read, cert };
})();
if (typeof module !== 'undefined') module.exports = Barcode;
