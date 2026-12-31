// Measures how well the print is centred on one card, from one photo of its front.
// 1. find the card  2. fit its four edges finely  3. flatten it to 20 px per mm  4. find where each border ends
(function (root) {
  const S = 20, PAD = 3 * S, CW = 63 * S, CH = 88 * S, W = CW + 2 * PAD, H = CH + 2 * PAD;   // a card is 63 x 88 mm; PAD shows a little of the table
  const median = a => { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : NaN; };

  // ---- find the card: every card-shaped set of four long straight lines is a candidate, the best supported one wins ----
  function findCard(cv, eng, Engine, full, dbg) {
    const k = Math.min(1, 900 / Math.max(full.cols, full.rows)), sm = new cv.Mat();
    cv.resize(full, sm, new cv.Size(Math.round(full.cols * k), Math.round(full.rows * k)), 0, 0, cv.INTER_AREA);
    const quads = eng.detect(sm).flatMap(g => g.qs), w = sm.cols, h = sm.rows;
    cv.GaussianBlur(sm, sm, new cv.Size(0, 0), 1.1); const px = new Uint8Array(sm.data); sm.delete();
    const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x; let best = 0;
      for (let c = 0; c < 3; c++) {
        const a = (px[(i + 1) * 4 + c] - px[(i - 1) * 4 + c]) / 2, b = (px[(i + w) * 4 + c] - px[(i - w) * 4 + c]) / 2, m = a * a + b * b;
        if (m > best) { best = m; gx[i] = a; gy[i] = b; }
      }
    }
    const lines = longLines(gx, gy, w, h), min = w * h * 0.08, ok = q => { const [a, b] = Engine.size(q), r = a / b; return a * b > min && r > 0.6 && r < 0.84; };
    const cand = quads.filter(ok).map(q => ({ q, s: 1 - shapeError(q, w, h) * 4 }));
    for (const [A, B] of [[lines[0], lines[1]]]) for (let i = 0; i < A.length; i++) for (let j = 0; j < A.length; j++) {
      const l = A[i], r = A[j]; if (r.mid - l.mid < w * 0.2) continue;
      for (let m = 0; m < B.length; m++) for (let n = 0; n < B.length; n++) {
        const t = B[m], b = B[n], hh = b.mid - t.mid, ww = r.mid - l.mid; if (hh < h * 0.15) continue;
        const ratio = Math.min(ww, hh) / Math.max(ww, hh); if (ratio < 0.58 || ratio > 0.86) continue;
        const c = [meet(l, t), meet(r, t), meet(r, b), meet(l, b)]; if (c.some(p => p[0] < -8 || p[1] < -8 || p[0] > w + 8 || p[1] > h + 8)) continue;
        const s = [t.part(c[0], c[1]), r.part(c[1], c[2]), b.part(c[3], c[2]), l.part(c[0], c[3])], lo = Math.min(...s); if (lo < 0.3) continue;
        const u = Engine.order(c), e = shapeError(u, w, h); if (e > 0.12) continue;
        cand.push({ q: u, s: lo * 0.5 + (s[0] + s[1] + s[2] + s[3]) / 8 - e * 4 });
      }
    }
    cand.sort((a, b) => b.s - a.s);
    const keep = [], area = c => { const [a, b] = Engine.size(c.q); return a * b; };
    for (const c of cand) {
      const q = c.q; if (!ok(q)) continue;
      const size = Engine.size(q)[0]; if (keep.some(o => Engine.gap(o.q, q) < size * 0.012)) continue;
      keep.push({ q, v: judge(px, gx, gy, w, h, q, Engine) }); if (keep.length >= 140) break;
    }
    // rough lines can sit a little off the true edge: snap the promising ones, then judge them again
    keep.sort((a, b) => b.v - a.v); const snapped = [];
    const large = keep.slice().sort((a, b) => area(b) - area(a)).filter(c => c.v > 0.3).slice(0, 22);
    for (const c of new Set([...keep.slice(0, 14), ...large])) {
      const e = [0, 1, 2, 3].map(i => fitEdge(px, w, h, c.q[i], c.q[(i + 1) % 4], Engine.size(c.q)[0] * 0.026, 50)), q = [0, 1, 2, 3].map(i => cross(e[(i + 3) % 4].line, e[i].line));
      if (!ok(q) || Engine.gap(q, c.q) > Engine.size(q)[0] * 0.06 || snapped.some(o => Engine.gap(o.q, q) < 0.8)) continue;
      snapped.push({ q, v: judge(px, gx, gy, w, h, q, Engine) });
    }
    keep.push(...snapped);
    if (dbg) dbg(keep.map(c => ({ q: c.q.map(p => p.map(v => (v + 0.5) / k - 0.5)), v: c.v })));
    if (!keep.length) return null;
    // the frame printed inside the card is card-shaped too, so take the largest among the good ones
    const top = Math.max(...keep.map(c => c.v)); if (top < 0.35) return null;
    const best = keep.find(c => c.v === top);
    let pick = best;
    for (const c of keep) if (c.v > top - (area(c) > area(best) * 1.3 ? 0.28 : 0.1) && area(c) > area(pick) * 1.02 && holds(c.q, best.q)) pick = c;
    const mm = Engine.size(pick.q)[0] / 63, doubt = pick.v < 0.8 || keep.some(c => c.v > pick.v - 0.2 && area(c) > area(pick) && Engine.gap(c.q, pick.q) > mm && holds(c.q, pick.q))
      || keep.some(c => c.v > pick.v - 0.05 && area(c) > area(pick) * 0.985 && Engine.gap(c.q, pick.q) > mm && !holds(pick.q, c.q));
    return { q: pick.q.map(p => p.map(v => (v + 0.5) / k - 0.5)), doubt };
  }
  // How far these corners are from any real view of a flat 63 x 88 mm rectangle. 0.04 is about one border width.
  function shapeError(q, w, h) {
    let best = 9; const D = Math.hypot(w, h);
    for (const f of [0.6, 0.75, 1, 1.6, 4]) {
      const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q.map(p => [(p[0] - w / 2) / (f * D), (p[1] - h / 2) / (f * D)]);
      const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3, den = dx1 * dy2 - dx2 * dy1 || 1e-9;
      const g = (sx * dy2 - dx2 * sy) / den, k = (dx1 * sy - sx * dy1) / den, a = [x1 - x0 + g * x1, y1 - y0 + g * y1, g], b = [x3 - x0 + k * x3, y3 - y0 + k * y3, k];
      const A = Math.hypot(...a), B = Math.hypot(...b), e = Math.abs(Math.log(A / B * 88 / 63)) + 0.6 * Math.abs((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (A * B)); if (e < best) best = e;
    }
    return best;
  }
  const holds = (o, q) => { const s = Math.hypot(q[0][0] - q[1][0], q[0][1] - q[1][1]) * 0.012; return q.every(p => o.every((a, i) => { const b = o[(i + 1) % 4], dx = b[0] - a[0], dy = b[1] - a[1]; return (dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / Math.hypot(dx, dy) > -s; })); };
  function meet(a, b) { const D = a.c * b.s - a.s * b.c; return [(a.r * b.s - b.r * a.s) / D, (a.c * b.r - b.c * a.r) / D]; }

  // straight lines x*c + y*s = r, up to 18 near upright and 18 near level
  function longLines(gx, gy, w, h) {
    const N = 180, off = Math.ceil(Math.hypot(w, h)), R = off + 2, acc = new Float32Array(N * R), C = [], Sn = [];
    for (let a = 0; a < N; a++) { C.push(Math.cos(a * Math.PI / N)); Sn.push(Math.sin(a * Math.PI / N)); }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, m = Math.hypot(gx[i], gy[i]); if (m < 3) continue;
      const a0 = Math.round(Math.atan2(gy[i], gx[i]) * N / Math.PI), v = Math.min(m, 14);
      for (let d = -2; d <= 2; d++) { const a = ((a0 + d) % N + N) % N; acc[a * R + ((x * C[a] + y * Sn[a] + off) >> 1)] += v; }
    }
    const fam = [[], []];
    for (let a = 0; a < N; a++) {
      const f = a <= 38 || a >= N - 38 ? 0 : Math.abs(a - 90) <= 38 ? 1 : -1; if (f < 0) continue;
      for (let r = 2; r < R - 2; r++) {
        const v = acc[a * R + r] + 0.5 * (acc[a * R + r - 1] + acc[a * R + r + 1]); if (v < 500) continue;
        fam[f].push([v, a, r]);
      }
    }
    return fam.map((L, f) => {
      L.sort((p, q) => q[0] - p[0]); const out = [];
      for (const [, a, r] of L.slice(0, 6000)) {
        let c = C[a], s = Sn[a], rho = r * 2 + 1 - off; if (f === 0 && c < 0) { c = -c; s = -s; rho = -rho; }
        const mid = f === 0 ? (rho - s * h / 2) / c : (rho - c * w / 2) / s, slope = f === 0 ? s / c : c / s;
        if (out.some(o => Math.abs(o.m0 - mid) < 5 && Math.abs(o.s0 - slope) < 0.09)) continue;
        const l = sharpen(gx, gy, w, h, c, s, rho, f); if (!l) continue;
        l.m0 = mid; l.s0 = slope;
        if (out.some(o => Math.abs(o.mid - l.mid) < 2.5 && Math.abs(o.c - l.c) + Math.abs(o.s - l.s) < 0.02)) continue;
        out.push(l); if (out.length >= 20) break;
      }
      return out;
    });
  }
  function sharpen(gx, gy, w, h, c, s, r, f) {
    const len = f === 0 ? h : w;
    const spot = (t, o) => { const x = f === 0 ? (r - s * t) / c + o : t, y = f === 0 ? t : (r - c * t) / s + o, X = Math.round(x), Y = Math.round(y); return X < 1 || Y < 1 || X >= w - 1 || Y >= h - 1 ? -1 : Y * w + X; };
    const run = reach => {
      const v = new Float32Array(len), at = new Float32Array(len);
      for (let t = 0; t < len; t++) for (let o = -reach; o <= reach; o++) { const i = spot(t, o); if (i < 0) continue; const g = Math.abs(gx[i] * c + gy[i] * s) - Math.abs(gx[i] * s - gy[i] * c) * 0.5; if (g > v[t]) { v[t] = g; at[t] = o; } }
      return { v, at };
    };
    for (const reach of [6, 4, 2]) {
      const { v, at } = run(reach); let n = 0, a = 0, b = 0, aa = 0, ab = 0;
      for (let t = 0; t < len; t++) if (v[t] > 2.5) { const q = Math.min(v[t], 14); n += q; a += q * t; b += q * at[t]; aa += q * t * t; ab += q * t * at[t]; }
      const D = n * aa - a * a; if (n < 60 || D < 1) return null;
      const m = (n * ab - a * b) / D, k = (b - m * a) / n;                      // offset = m t + k along the free axis
      if (f === 0) { const S0 = -s / c + m, R0 = r / c + k, z = Math.hypot(1, S0); c = 1 / z; s = -S0 / z; r = R0 / z; }
      else { const S0 = -c / s + m, R0 = r / s + k, z = Math.hypot(1, S0); s = 1 / z; c = -S0 / z; r = R0 / z; }
    }
    const { v } = run(2), sum = new Float32Array(len + 1); for (let t = 0; t < len; t++) sum[t + 1] = sum[t] + Math.min(1, v[t] / 5);
    return { c, s, r, mid: f === 0 ? (r - s * h / 2) / c : (r - c * w / 2) / s,
      part(p, q) { let a = f === 0 ? p[1] : p[0], b = f === 0 ? q[1] : q[0]; const d = b - a; a = Math.max(0, Math.round(a + d * 0.06)); b = Math.min(len, Math.round(b - d * 0.06)); return b > a + 10 ? (sum[b] - sum[a]) / (d * 0.88) : 0; } };
  }

  // 0..1: does the colour really change all along these four sides?
  function judge(px, gx, gy, w, h, q, Engine) {
    const [cw, ch] = Engine.size(q), mm = cw / 63, sides = [], X = (x, y, c) => px[(Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))) * 4 + c];
    for (let e = 0; e < 4; e++) {
      const a = q[e], b = q[(e + 1) % 4], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), nx = -dy / L, ny = dx / L; let hit = 0; const n = 48;   // normal points into the card
      for (let i = 0; i < n; i++) {
        const t = 0.07 + 0.86 * i / (n - 1), x = a[0] + dx * t, y = a[1] + dy * t; let step = 0, g = 0;
        if (x < 1 || y < 1 || x > w - 2 || y > h - 2) continue;
        for (let c = 0; c < 3; c++) { let u = 0; for (const d of [0.55, 0.9, 1.3]) u += X(x + nx * Math.max(2, d * mm), y + ny * Math.max(2, d * mm), c) - X(x - nx * Math.max(2, d * mm), y - ny * Math.max(2, d * mm), c); step += Math.abs(u) / 3; }
        for (let o = -2; o <= 2; o++) { const j = Math.round(y + ny * o) * w + Math.round(x + nx * o); if (j >= 0 && j < gx.length) g = Math.max(g, Math.abs(gx[j] * nx + gy[j] * ny) - Math.abs(gx[j] * ny - gy[j] * nx) * 0.5); }
        hit += Math.min(1, step / 30) * 0.5 + Math.min(1, g / 5) * 0.5;
      }
      sides.push(hit / n);
    }
    return Math.min(...sides) * 0.5 + (sides[0] + sides[1] + sides[2] + sides[3]) / 8 - Math.max(0, shapeError(q, w, h) - 0.006) * 5;
  }

  // best straight edge near the line a-b
  function fitEdge(px, w, h, a, b, reach, n = 110) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy), tx = dx / len, ty = dy / len, nx = -ty, ny = tx, pts = [], m = Math.ceil(reach) + 2, W2 = 2 * m + 1, wide = Math.max(1.5, len / 88 * 0.12);
    const at = (x, y, c) => {
      const x0 = Math.floor(x), y0 = Math.floor(y); if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return NaN;
      const fx = x - x0, fy = y - y0, i = (y0 * w + x0) * 4 + c;
      return (px[i] * (1 - fx) + px[i + 4] * fx) * (1 - fy) + (px[i + w * 4] * (1 - fx) + px[i + w * 4 + 4] * fx) * fy;
    };
    for (let i = 0; i < n; i++) {
      const t = 0.07 + 0.86 * i / (n - 1), x = a[0] + dx * t, y = a[1] + dy * t, g = new Float32Array(W2);
      for (let j = 0; j < W2; j++) for (let c = 0; c < 3; c++) {
        let u = 0; for (const z of [-3, 0, 3]) u += at(x + nx * (j - m + wide) + tx * z, y + ny * (j - m + wide) + ty * z, c) - at(x + nx * (j - m - wide) + tx * z, y + ny * (j - m - wide) + ty * z, c);
        g[j] += Math.abs(u) / 3;
      }
      const peaks = []; for (let j = 1; j < W2 - 1; j++) if (g[j] > 14 && g[j] >= g[j - 1] && g[j] > g[j + 1]) peaks.push(j);
      peaks.sort((p, q) => g[q] - g[p]);
      for (const j of peaks.slice(0, 3)) { const den = g[j - 1] - 2 * g[j] + g[j + 1], sub = den ? 0.5 * (g[j - 1] - g[j + 1]) / den : 0; pts.push([t * len, j - m + sub, i, Math.min(1, g[j] / 60)]); }
    }
    const tol = Math.max(1, len / 88 * 0.07), max = reach / len * 2.2;
    const score = (s, o) => { let v = 0, last = -1, top = 0; for (const p of pts) { if (p[2] !== last) { v += top; top = 0; last = p[2]; } if (Math.abs(p[1] - s * p[0] - o) < tol) top = Math.max(top, 0.6 + 0.4 * p[3]); } return v + top; };
    let best = [0, 0, 0];
    for (let i = 0; i < pts.length; i += 2) for (let j = i + (n >> 2); j < pts.length; j += n > 80 ? 7 : 4) {
      if (pts[j][2] - pts[i][2] < n * 0.23) continue; const s = (pts[j][1] - pts[i][1]) / (pts[j][0] - pts[i][0]); if (Math.abs(s) > max) continue;
      const o = pts[i][1] - s * pts[i][0], v = score(s, o); if (v > best[0]) best = [v, s, o];
    }
    let [, s, o] = best, inl = [];
    for (let k = 0; k < 3; k++) {
      inl = pts.filter(p => Math.abs(p[1] - s * p[0] - o) < tol); if (inl.length < n * 0.2) return { line: [a, b], share: 0 };
      const mx = inl.reduce((z, p) => z + p[0], 0) / inl.length, my = inl.reduce((z, p) => z + p[1], 0) / inl.length; let u = 0, v = 0;
      for (const p of inl) { u += (p[0] - mx) * (p[1] - my); v += (p[0] - mx) ** 2; } s = v ? u / v : 0; o = my - s * mx;
    }
    const P = t => { const d = s * t * len + o; return [a[0] + dx * t + nx * d, a[1] + dy * t + ny * d]; };
    return { line: [P(0), P(1)], share: new Set(inl.map(p => p[2])).size / n };
  }
  function cross([a, b], [c, d]) {
    const x1 = a[0] - b[0], y1 = a[1] - b[1], x2 = c[0] - d[0], y2 = c[1] - d[1], D = x1 * y2 - y1 * x2;
    if (Math.abs(D) < 1e-6) return b;
    const p = a[0] * b[1] - a[1] * b[0], q = c[0] * d[1] - c[1] * d[0];
    return [(p * x2 - x1 * q) / D, (p * y2 - y1 * q) / D];
  }

  function flatten(cv, full, q) {
    const a = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat()), b = cv.matFromArray(4, 1, cv.CV_32FC2, [PAD, PAD, PAD + CW, PAD, PAD + CW, PAD + CH, PAD, PAD + CH].map(v => v - 0.5));
    const M = cv.getPerspectiveTransform(a, b), out = new cv.Mat();
    cv.warpPerspective(full, out, M, new cv.Size(W, H), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
    a.delete(); b.delete(); M.delete(); return out;
  }

  // Walk inward from one card edge and stop at the first edge that runs along most of the side.
  function borderEnd(px, side) {
    const lo = Math.round(0.9 * S), hi = Math.round(8 * S), vert = side === 'l' || side === 'r', long = vert ? CH : CW, from = Math.round(long * (side === 'b' ? 0.08 : 0.16)), to = long - from;
    const step = d => side === 'l' ? PAD + d : side === 'r' ? PAD + CW - 1 - d : side === 't' ? PAD + d : PAD + CH - 1 - d;
    const lines = [], cols = [], n = hi + 6;
    for (let p = from; p < to; p += side === 'b' ? 5 : 8) {
      if (side === 'b' && p > long * 0.3 && p < long * 0.7) continue;       // the copyright line sits in the middle of the bottom border
      const prof = new Float32Array(n * 3);
      for (let d = 0; d < n; d++) for (let c = 0; c < 3; c++) {
        let s = 0; for (let w = -3; w <= 3; w += 2) { const x = vert ? step(d) : PAD + p + w, y = vert ? PAD + p + w : step(d); s += px[(y * W + x) * 4 + c]; }
        prof[d * 3 + c] = s / 4;
      }
      const g = new Float32Array(n);
      for (let d = 3; d < n - 3; d++) { let m = 0; for (let c = 0; c < 3; c++) m += Math.abs(prof[(d + 2) * 3 + c] + prof[(d + 3) * 3 + c] - prof[(d - 2) * 3 + c] - prof[(d - 3) * 3 + c]) / 2; g[d] = m; }
      lines.push(g); cols.push(prof);
    }
    const near = (g, d, T) => { let k = -1; for (let j = d - 3; j <= d + 3; j++) if (g[j] > T && g[j] >= g[j - 1] && g[j] >= g[j + 1] && (k < 0 || g[j] > g[k])) k = j; return k; };
    // the colour must stay changed past the edge: small print inside the border does not count
    const lasts = d => cols.filter(f => { const a = Math.max(2, d - 6), z = d + Math.round(1.25 * S); let m = 0; for (let c = 0; c < 3; c++) m += Math.abs(f[Math.min(n - 1, z) * 3 + c] - f[a * 3 + c]); return m > 30; }).length / cols.length > 0.5;
    // averaged stretches of the side: shows faint but real edges, hides grain
    const parts = Array.from({ length: 10 }, (_, k) => { const g = cols.slice(Math.floor(k * cols.length / 10), Math.floor((k + 1) * cols.length / 10)); return Float32Array.from({ length: n * 3 }, (_, i) => g.reduce((s, f) => s + f[i], 0) / g.length); });
    const faint = j => parts.filter(f => { let m = 0; for (let c = 0; c < 3; c++) m += Math.abs(f[(j + 5) * 3 + c] - f[(j - 5) * 3 + c]); return m > 16; }).length / parts.length;
    const share = (d, T) => lines.reduce((s, g) => s + (near(g, d, T) >= 0), 0) / lines.length, raw = [];
    for (let d = lo; d < hi; d++) raw[d] = 0.45 * share(d, 24) + 0.25 * share(d, 42) + 0.3 * faint(d);
    const out = [];
    for (let d = lo; d < hi; d++) {
      const v = raw[d]; if (v < 0.22 || v < (raw[d - 1] ?? 0) || v < (raw[d + 1] ?? 0) || out.some(o => d - o.d < 5 && o.v >= v)) continue;
      const T = share(d, 42) > 0.5 ? 42 : 24, stays = lasts(d);
      const hits = lines.map(g => [g, near(g, d, T)]).filter(h => h[1] >= 0).map(([g, k]) => { const D = g[k - 1] - 2 * g[k] + g[k + 1], s = D ? 0.5 * (g[k - 1] - g[k + 1]) / D : 0; return k + (Math.abs(s) < 1 ? s : 0); });
      const mid = hits.length > 4 ? median(hits) : d, tight = hits.filter(h => Math.abs(h - mid) < 1.6).length / lines.length;
      // Only claim to be sure when nothing fainter comes earlier, the border is one plain colour, and its width is believable.
      let earlier = 0; for (let j = lo; j < mid - 0.5 * S; j++) if (side !== 'b' || lasts(j)) earlier = Math.max(earlier, faint(j));
      const deep = Math.max(lo, Math.round(mid * 0.55)), tone = [0, 1, 2].map(c => median(cols.map(f => f[deep * 3 + c])));
      const plain = cols.filter(f => [0, 1, 2].reduce((s, c) => s + Math.abs(f[deep * 3 + c] - tone[c]), 0) < 75).length / cols.length;
      out.push({ d, v: v + (stays ? 0.15 : -0.15) + 0.1 * plain, at: mid + 0.5, sure: stays && tight > 0.42 && earlier < 0.75 && plain > 0.5 && mid < 4.7 * S });
    }
    out.push({ d: 3 * S, v: 0, at: 3 * S, sure: false });
    // the border ends at the first clear edge: later ones lose a little for every good one before them
    let before = 0; for (const o of out.sort((a, b) => a.d - b.d)) { const v = o.v; o.v -= 0.45 * before; before = Math.max(before, v); }
    return out;
  }
  // The printed frame is nearly the same size on every card, so the two borders across from each other must add up.
  function pair(A, B) {
    let best = null;
    for (const a of A) for (const b of B) { const sum = (a.at + b.at) / S, v = a.v + b.v - 0.14 * Math.min(9, ((sum - 5.7) / 1.1) ** 2); if (!best || v > best.v) best = { v, a, b }; }
    const sum = (best.a.at + best.b.at) / S, fits = sum > 4.5 && sum < 7.2;
    return [best.a, best.b].map(o => ({ ...o, sure: o.sure && fits }));
  }
  function measure(cv, eng, Engine, data, w, h, given) {       // given: corners placed by hand
    const full = new cv.Mat(h, w, cv.CV_8UC4); full.data.set(data);
    try {
      const card = given ? { q: given } : findCard(cv, eng, Engine, full); if (!card) return { found: false };
      let q = card.q;
      let share = 0;
      if (given) {                       // only settle onto an edge that is right there
        const e = [0, 1, 2, 3].map(i => fitEdge(data, w, h, q[i], q[(i + 1) % 4], Engine.size(q)[0] * 0.006)).map((x, i) => x.share > 0.6 ? x.line : [q[i], q[(i + 1) % 4]]);
        q = [0, 1, 2, 3].map(i => cross(e[(i + 3) % 4], e[i])); share = 1;
      } else for (let pass = 0; pass < 2; pass++) {
        const reach = Engine.size(q)[0] * (pass ? 0.008 : 0.022), e = [0, 1, 2, 3].map(i => fitEdge(data, w, h, q[i], q[(i + 1) % 4], reach));
        const next = [0, 1, 2, 3].map(i => cross(e[(i + 3) % 4].line, e[i].line));
        if (Engine.gap(next, q) > Engine.size(q)[0] * 0.06) break;
        q = next; share = Math.min(...e.map(x => x.share));
      }
      const flat = flatten(cv, full, q), img = new Uint8ClampedArray(flat.data); flat.delete();
      const b = {}; [b.l, b.r] = pair(borderEnd(img, 'l'), borderEnd(img, 'r')); [b.t, b.b] = pair(borderEnd(img, 't'), borderEnd(img, 'b'));
      return { found: true, q, img, w: W, h: H, mm: S, wide: Engine.size(q)[0], edgeSure: share > 0.5 && !card.doubt,
        lines: { L: PAD, R: PAD + CW, T: PAD, B: PAD + CH, l: PAD + b.l.at, r: PAD + CW - b.r.at, t: PAD + b.t.at, b: PAD + CH - b.b.at },
        sure: { l: b.l.sure, r: b.r.sure, t: b.t.sure, b: b.b.sure } };
    } finally { full.delete(); }
  }
  const api = { measure };
  if (typeof module !== 'undefined') module.exports = api; else root.Centering = api;
})(typeof self !== 'undefined' ? self : this);
