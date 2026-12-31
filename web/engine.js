// Card scanner engine: finds cards in a frame, identifies them, follows them between frames.
// Runs in the phone's web worker and, unchanged, in Node for tests.
(function (root) {
  const TW = 64, TH = 90, NF = 1080;
  const ACCEPT = 0.60;      // match score needed to name a card
  const SURE = 0.72;        // score that is enough from a single frame
  const MARGIN = 0.05;      // lead needed over the best different-looking card
  const READABLE = 2.5;     // letter-reader score at which the text alone decides the language
  const WORK = 1120;        // longest side used for finding cards
  const TIE = 0.06;         // printings this close look the same to the camera

  const baseName = n => n.split(' - ')[0].split(' (')[0].toLowerCase();

  class Engine {
    constructor(cv, info, prints, proj, text) {
      this.text = text;                                       // weights of the letter reader
      this.jp = Uint8Array.from(info.cards, c => info.jp[c[3]]);
      this.cv = cv; this.info = info; this.D = info.dim;
      this.prints = prints; this.N = info.cards.length;
      this.mean = proj.subarray(0, NF); this.P = proj.subarray(NF);
      this.op = Uint8Array.from(info.cards, c => info.op ? info.op[c[3]] : 0);      // One Piece
      // One Piece has hundreds of different Luffys, so there the card number is part of the name
      this.names = info.cards.map((c, i) => baseName(c[1]) + (this.op[i] ? ' ' + c[2] : ''));
      this.norms = new Float32Array(this.N);
      for (let i = 0; i < this.N; i++) {
        let s = 0; for (let d = 0, o = i * this.D; d < this.D; d++) s += prints[o + d] ** 2;
        this.norms[i] = 1 / Math.sqrt(s || 1);
      }
      this.scores = new Float32Array(this.N);
      this.tracks = []; this.nextId = 1; this.frame = 0;
    }

    // ---------- fingerprint ----------
    area(src, w, h, W, H, out, off) {   // same as OpenCV INTER_AREA
      const sx = w / W, sy = h / H;
      for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
        const x0 = X * sx, x1 = x0 + sx, y0 = Y * sy, y1 = y0 + sy;
        let s = 0;
        for (let y = Math.floor(y0); y < Math.min(h, Math.ceil(y1 - 1e-6)); y++) {
          const wy = Math.min(y + 1, y1) - Math.max(y, y0);
          for (let x = Math.floor(x0); x < Math.min(w, Math.ceil(x1 - 1e-6)); x++)
            s += src[y * w + x] * wy * (Math.min(x + 1, x1) - Math.max(x, x0));
        }
        out[off + Y * W + X] = s / (sx * sy);
      }
    }

    feature(rgba) {
      const n = TW * TH, y = new Float32Array(n), a = new Float32Array(n), b = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const R = rgba[i * 4], G = rgba[i * 4 + 1], B = rgba[i * 4 + 2];
        y[i] = 0.299 * R + 0.587 * G + 0.114 * B; a[i] = R - G; b[i] = (R + G) * 0.5 - B;
      }
      const f = new Float32Array(NF);
      this.area(y, TW, TH, 24, 30, f, 0);
      this.area(a, TW, TH, 12, 15, f, 720);
      this.area(b, TW, TH, 12, 15, f, 900);
      const mean = (s, e) => { let m = 0; for (let i = s; i < e; i++) m += f[i]; return m / (e - s); };
      const m0 = mean(0, 720), m1 = mean(720, 900), m2 = mean(900, 1080);
      let v = 0; for (let i = 0; i < 720; i++) v += (f[i] - m0) ** 2;
      const s = Math.sqrt(v / 720) + 8;
      for (let i = 0; i < NF; i++) f[i] = (f[i] - (i < 720 ? m0 : i < 900 ? m1 : m2)) / s;
      return f;
    }

    embed(rgba) {
      const f = this.feature(rgba), e = new Float32Array(this.D);
      for (let i = 0; i < NF; i++) f[i] -= this.mean[i];
      let q = 0;
      for (let d = 0; d < this.D; d++) {
        let s = 0; const o = d * NF;
        for (let i = 0; i < NF; i++) s += this.P[o + i] * f[i];
        e[d] = s; q += s * s;
      }
      q = 1 / Math.sqrt(q || 1);
      for (let d = 0; d < this.D; d++) e[d] *= q;
      return e;
    }

    scoreOne(e, i) {
      let s = 0; for (let d = 0, o = i * this.D; d < this.D; d++) s += e[d] * this.prints[o + d];
      return s * this.norms[i];
    }

    search(e, lang = -1) {   // best card, its look-alike printings, and the best different card
      const S = this.scores, D = this.D, P = this.prints;
      let best = lang < 0 ? 0 : this.jp.indexOf(lang);
      for (let i = 0, o = 0; i < this.N; i++, o += D) {
        let s = 0;
        for (let d = 0; d < D; d += 4)
          s += e[d] * P[o + d] + e[d + 1] * P[o + d + 1] + e[d + 2] * P[o + d + 2] + e[d + 3] * P[o + d + 3];
        S[i] = s * this.norms[i];
        if (S[i] > S[best] && (lang < 0 || this.jp[i] === lang)) best = i;
      }
      // The same picture is often printed in both languages, so compare rivals within one language
      // and keep the best candidates of the other language ready in case the text says so.
      let other = -1, twin = -1; const same = [], jp = this.jp, bl = jp[best], alt = [];
      for (let i = 0; i < this.N; i++) {
        const nm = this.names[i] === this.names[best];
        if (jp[i] === bl) {
          if (nm) { if (S[i] > S[best] - TIE) same.push(i); }
          else if (S[i] > other) other = S[i];
        } else if ((nm && S[i] > S[best] - 0.22) || S[i] > S[best] - 0.08) { alt.push(i); if (S[i] > twin) twin = S[i]; }
      }
      const other8 = alt.filter(i => S[i] > twin - TIE).sort((a, b) => S[b] - S[a]).slice(0, 8);
      same.sort((a, b) => S[b] - S[a]);
      // foil patterns are nearly invisible to a camera: on a near tie, assume the regular version
      const C = this.info.cards, B = C[best];
      const special = i => (this.op[i] ? C[i][1].replace(/ \(\d{3}\)/, '') : C[i][1]).includes('(');      // "Kuzan (033)" is a regular One Piece card
      if (special(best)) {
        const num = c => c[2].replace(/^0+/, '');
        const plain = same.find(i => !special(i) && num(C[i]) === num(B) && S[i] > S[best] - (this.op[best] ? 0.04 : 0.02));
        if (plain !== undefined) best = plain;
        else if (this.op[best]) {      // only stamped promos look like this: assume the cheapest, never a rare winner's card
          const price = i => Math.min(Infinity, ...Object.values(C[i][5]).map(p => p[0] ?? p[2] ?? p[1]));
          best = same.filter(i => S[i] > S[best] - 0.04).reduce((a, b) => price(b) < price(a) ? b : a, best);
        }
      }
      return { card: best, score: S[best], margin: S[best] - other, same: same.slice(0, this.op[best] ? 20 : 8), twins: other8 };
    }

    // ---------- Japanese or Latin letters ----------
    // Small network from build/train_text.py: every spot on the card votes Japanese (+) or Latin (-)
    // and says how much its vote should count. In: 320x448 grey. Out: one number, sure beyond about 2.
    conv(x, cin, h, w, cout, k, stride, pad, dw, relu) {
      const W = this.text, H = Math.floor((h + 2 * pad - k) / stride) + 1, Q = Math.floor((w + 2 * pad - k) / stride) + 1;
      const out = new Float32Array(cout * H * Q), nw = dw ? cout * k * k : cout * cin * k * k, w0 = this.at, b0 = w0 + nw;
      this.at = b0 + cout;
      for (let o = 0; o < cout; o++) {
        const base = o * H * Q;
        out.fill(W[b0 + o], base, base + H * Q);
        if (k === 1) {        // mix channels, four at a time
          const n = h * w, p = w0 + o * cin;
          for (let c = 0; c < cin; c += 4) {
            const a = W[p + c], b = W[p + c + 1], d = W[p + c + 2], e = W[p + c + 3], i0 = c * n, i1 = i0 + n, i2 = i1 + n, i3 = i2 + n;
            for (let i = 0; i < n; i++) out[base + i] += a * x[i0 + i] + b * x[i1 + i] + d * x[i2 + i] + e * x[i3 + i];
          }
          continue;
        }
        if (k === 3) {        // whole rows of three at once; the edge columns separately
          for (let c = dw ? o : 0, ce = dw ? o + 1 : cin; c < ce; c++) for (let ky = 0; ky < 3; ky++) {
            const p = w0 + (dw ? o : o * cin + c) * 9 + ky * 3, a = W[p], b = W[p + 1], e = W[p + 2];
            for (let Y = 0; Y < H; Y++) {
              const y = Y * stride + ky - 1;
              if (y < 0 || y >= h) continue;
              const r = (c * h + y) * w, d = base + Y * Q, last = (Q - 1) * stride;
              out[d] += b * x[r] + e * x[r + 1];
              if (stride === 1) for (let X = 1; X < Q - 1; X++) out[d + X] += a * x[r + X - 1] + b * x[r + X] + e * x[r + X + 1];
              else for (let X = 1; X < Q - 1; X++) out[d + X] += a * x[r + 2 * X - 1] + b * x[r + 2 * X] + e * x[r + 2 * X + 1];
              out[d + Q - 1] += a * x[r + last - 1] + b * x[r + last] + (last + 1 < w ? e * x[r + last + 1] : 0);
            }
          }
          continue;
        }
        for (let c = dw ? o : 0, ce = dw ? o + 1 : cin; c < ce; c++) for (let ky = 0; ky < k; ky++) for (let kx = 0; kx < k; kx++) {
          const v = W[w0 + (dw ? o : o * cin + c) * k * k + ky * k + kx];
          const X0 = Math.max(0, Math.ceil((pad - kx) / stride)), X1 = Math.min(Q, Math.floor((w - 1 + pad - kx) / stride) + 1);
          for (let Y = 0; Y < H; Y++) {
            const y = Y * stride + ky - pad;
            if (y < 0 || y >= h) continue;
            const r = c * h * w + y * w + kx - pad, d = base + Y * Q;
            if (stride === 1) for (let X = X0; X < X1; X++) out[d + X] += v * x[r + X];
            else for (let X = X0; X < X1; X++) out[d + X] += v * x[r + X * 2];
          }
        }
      }
      if (relu) for (let i = 0; i < out.length; i++) if (out[i] < 0) out[i] = 0;
      return [out, cout, H, Q];
    }
    letters(g) {
      const n = g.length, x = new Float32Array(n); let m = 0, s = 0;
      for (let i = 0; i < n; i++) m += g[i]; m /= n;
      for (let i = 0; i < n; i++) s += (g[i] - m) ** 2; s = Math.sqrt(s / n) + 8;
      for (let i = 0; i < n; i++) x[i] = (g[i] - m) / s;
      this.at = 0;
      let l = this.conv(x, 1, 448, 320, 8, 5, 2, 2, false, true);
      l = this.conv(l[0], l[1], l[2], l[3], 16, 3, 2, 1, false, true);
      for (const [c, st] of [[32, 1], [48, 2], [64, 1]]) {
        l = this.conv(l[0], l[1], l[2], l[3], l[1], 3, st, 1, true, true);
        l = this.conv(l[0], l[1], l[2], l[3], c, 1, 1, 0, false, true);
      }
      l = this.conv(l[0], l[1], l[2], l[3], 2, 1, 1, 0, false, false);
      const o = l[0], k = o.length / 2; let top = -Infinity, a = 0, b = 0;
      for (let i = k; i < 2 * k; i++) if (o[i] > top) top = o[i];
      for (let i = 0; i < k; i++) { const e = Math.exp(o[k + i] - top); a += e * o[i]; b += e; }
      return a / b;
    }
    readText(full, zoom, t) {
      const q = t.q.map(p => [p[0] * zoom, p[1] * zoom]), px = t.w * zoom;
      const look = (q, px) => {
        const c = this.warp(full, q, 320, 448, px > 480 ? 2 : 1), g = new Float32Array(320 * 448);
        for (let i = 0; i < g.length; i++) g[i] = 0.299 * c[i * 4] + 0.587 * c[i * 4 + 1] + 0.114 * c[i * 4 + 2];
        return Math.max(-8, Math.min(8, this.letters(g)));
      };
      let v = look(q, px);
      if (Engine.SECOND && Math.abs(v) < 3.5 && px > 180)    // unclear: look closer at the name, then at the attack text
        v = Math.max(-8, Math.min(8, v + 0.6 * look(Engine.rect(q, 0, 0, 0.6, 0.6), px * 0.6) + 0.6 * look(Engine.rect(q, 0.08, 0.42, 0.66, 1), px * 0.58)));
      if (px > t.readPx * 1.25) { t.readPx = px; t.reads = Math.min(t.reads, 1); }   // closer than before: trust the new look more
      t.reads++; t.readAt = this.frame;
      t.textV += (v - t.textV) * Math.max(1 / t.reads, 0.2);
      this.setLang(full, zoom, t);
    }
    setLang(full, zoom, t) {
      const op = this.op[t.card] === 1, readable = t.textV <= -READABLE || t.textV >= (op ? 5 : READABLE);      // it learned on Pokemon: One Piece lettering can look a little Japanese to it
      if (readable) { t.lang = t.textV > 0 ? 1 : 0; t.langSure = true; }   // stays until clear letters say otherwise
      // letters not readable yet: never claim Japanese if the same card exists in English
      t.isJp = t.lang >= 0 ? t.lang === 1 : this.jp[t.card] === 1 && !t.twins.length;
      const want = t.isJp ? 1 : 0;
      if (this.jp[t.card] === want || t.lookAt > this.frame) return;
      if (t.twins.length) { const old = t.same; t.same = t.twins; t.twins = old; t.card = t.same[0]; }
      else if (readable && !op) {     // look specifically for this card in the other language
        t.lookAt = this.frame + 12;
        const m = this.search(this.embed(this.warp(full, t.q.map(p => [p[0] * zoom, p[1] * zoom]))), want);
        if (m.score > 0.5 && (this.names[m.card] === this.names[t.card] ? m.score > t.score - 0.3 : m.score > t.score - 0.1)) { t.twins = t.same; t.same = m.same; t.card = m.card; }
      }
    }
    // ---------- geometry ----------
    warp(src, q, W = TW, H = TH, k = 2) {
      const cv = this.cv, w = W * k, h = H * k;
      const a = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat());
      const b = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
      const M = cv.getPerspectiveTransform(a, b), big = new cv.Mat(), sm = new cv.Mat();
      cv.warpPerspective(src, big, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
      cv.resize(big, sm, new cv.Size(W, H), 0, 0, cv.INTER_AREA);
      const out = new Uint8Array(sm.data);
      a.delete(); b.delete(); M.delete(); big.delete(); sm.delete();
      return out;
    }

    // map card-relative points (0..1) through the card's quad
    static project(q, pts) {
      const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
      const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3;
      const den = dx1 * dy2 - dx2 * dy1 || 1e-9;
      const g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den;
      const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
      return pts.map(([u, v]) => { const w = g * u + h * v + 1; return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w]; });
    }
    static rect(q, l, t, r, b) { return Engine.project(q, [[l, t], [r, t], [r, b], [l, b]]); }
    static center(q) { return [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4]; }
    static size(q) {
      const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      return [(d(q[0], q[1]) + d(q[3], q[2])) / 2, (d(q[0], q[3]) + d(q[1], q[2])) / 2];
    }

    static order(p) {   // clockwise from top-left, with the long side vertical in card terms
      const c = Engine.center(p);
      p = p.slice().sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
      const [w, h] = Engine.size(p);
      if (w > h) p = [p[1], p[2], p[3], p[0]];
      // of the two upright readings take the one whose top edge is higher (or further left when sideways)
      const t = [(p[0][0] + p[1][0]) / 2 - c[0], (p[0][1] + p[1][1]) / 2 - c[1]];
      if (t[1] > Math.abs(t[0]) * 0.2 || (Math.abs(t[1]) <= Math.abs(t[0]) * 0.2 && t[0] > 0)) p = [p[2], p[3], p[0], p[1]];
      return p;
    }

    static plausible(q, W, H) {
      const [w, h] = Engine.size(q), r = w / h, a = w * h;
      if (w < 38 || r < 0.5 || r > 0.95 || a > W * H * 0.85) return false;
      const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      const t = d(q[0], q[1]) / d(q[3], q[2]), s = d(q[0], q[3]) / d(q[1], q[2]);
      if (t < 0.65 || t > 1.54 || s < 0.65 || s > 1.54) return false;
      const c = Engine.center(q);
      return c[0] > 0 && c[1] > 0 && c[0] < W && c[1] < H;
    }

    detect(rgba) {
      const cv = this.cv, W = rgba.cols, H = rgba.rows, found = [];
      const gray = new cv.Mat(), edges = new cv.Mat(), hier = new cv.Mat();
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
      const kernel = cv.Mat.ones(3, 3, cv.CV_8U);
      const collect = () => {
        const cs = new cv.MatVector();
        cv.findContours(edges, cs, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
        for (let i = 0; i < cs.size(); i++) {
          const c = cs.get(i), box = cv.boundingRect(c);
          if (box.width > 36 && box.height > 36 && box.width * box.height > W * H * 0.006) {
            const hull = new cv.Mat(); cv.convexHull(c, hull);
            const per = cv.arcLength(hull, true), area = cv.contourArea(hull);
            for (const k of [0.02, 0.035, 0.05, 0.07]) {
              const ap = new cv.Mat(); cv.approxPolyDP(hull, ap, k * per, true);
              if (ap.rows === 4) {
                const d = ap.data32S, q = Engine.order([[d[0], d[1]], [d[2], d[3]], [d[4], d[5]], [d[6], d[7]]]);
                if (cv.contourArea(ap) > area * 0.88 && Engine.plausible(q, W, H)) found.push({ q, a: area });
                ap.delete(); break;
              }
              const few = ap.rows < 4; ap.delete(); if (few) break;
            }
            hull.delete();
          }
          c.delete();
        }
        cs.delete();
      };
      for (const [lo, hi] of [[25, 70], [60, 150]]) {
        cv.Canny(gray, edges, lo, hi); cv.dilate(edges, edges, kernel); collect();
      }
      cv.adaptiveThreshold(gray, edges, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY, 51, -4); collect();
      [gray, edges, hier, kernel].forEach(m => m.delete());

      // group nested/duplicate outlines of the same card
      found.sort((a, b) => b.a - a.a);
      this.outlines = found;           // for readSlab(): a graded card sits inside several outlines
      const groups = [];
      for (const f of found) {
        const c = Engine.center(f.q), w = Engine.size(f.q)[0];
        const g = groups.find(g => Math.hypot(g.c[0] - c[0], g.c[1] - c[1]) < g.w * 0.16 && w > g.w * 0.72);
        if (g) { if (g.qs.length < 5 && g.qs.every(q => Engine.gap(q, f.q) > g.w * 0.02)) g.qs.push(f.q); }
        else groups.push({ c, w, qs: [f.q] });
      }
      return groups;
    }
    static gap(a, b) { let m = 0; for (let i = 0; i < 4; i++) m = Math.max(m, Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1])); return m; }

    // ---------- identify ----------
    refine(src, q, card, score, steps) {   // nudge corners while the match keeps improving
      for (const s of steps) {
        let moved = true, guard = 0;
        while (moved && guard++ < 3) {
          moved = false;
          for (const [l, t, r, b] of [[s, 0, s, 0], [-s, 0, -s, 0], [0, s, 0, s], [0, -s, 0, -s], [s, s, -s, -s], [-s, -s, s, s], [s, 0, -s, 0], [0, s, 0, -s], [-s, 0, s, 0], [0, -s, 0, s]]) {
            const t2 = Engine.rect(q, l, t, 1 + r, 1 + b), v = this.scoreOne(this.embed(this.warp(src, t2)), card);
            if (v > score + 0.004) { score = v; q = t2; moved = true; }
          }
        }
      }
      return { q, score };
    }

    identify(src, quads, thorough) {
      let best = null;
      const flip = q => [q[2], q[3], q[0], q[1]];
      const tryQ = q => {
        const m = this.search(this.embed(this.warp(src, q)));
        if (!best || m.score > best.score) best = { ...m, q };
      };
      for (const q of quads) { tryQ(q); if (best.score > SURE) break; }
      if (best.score < ACCEPT) tryQ(Engine.rect(quads[0], 0.035, 0.03, 0.965, 0.97));
      if (best.score < ACCEPT && thorough) { tryQ(flip(quads[0])); }
      if (best.score > 0.42 && best.score < 0.85) {
        const r = this.refine(src, best.q, best.card, best.score, [0.03, 0.015]);
        if (r.score > best.score) { const m = this.search(this.embed(this.warp(src, r.q))); best = { ...m, q: r.q }; }
      }
      best.ok = best.score >= ACCEPT && best.margin >= MARGIN;
      return best;
    }

    process(data, W, H, opt = {}) {
      const cv = this.cv, now = Date.now, t0 = now(), budget = opt.budget || 110;   // ms for naming cards, on top of finding and following them
      // cards are found on a smaller copy (fast); letters are read from the full picture
      const full = new cv.Mat(H, W, cv.CV_8UC4); full.data.set(data);
      const zoom = Math.max(1, Math.max(W, H) / WORK); let src = full;
      if (zoom > 1) { W = Math.round(W / zoom); H = Math.round(H / zoom); src = new cv.Mat(); cv.resize(full, src, new cv.Size(W, H), 0, 0, cv.INTER_AREA); }
      this.frame++;
      const groups = this.detect(src), tDet = now() - t0, used = new Set();
      const near = (c, w, skip) => this.tracks.find(t => t !== skip && Engine.clash(t, { c, w, card: -1 }));
      // an outline much bigger than a card we already know, with that card inside, is the page or a pocket row
      const wraps = g => this.tracks.some(t => t.card >= 0 && g.w > t.w * 1.5 && Math.hypot(t.c[0] - g.c[0], t.c[1] - g.c[1]) < g.w * 0.8);

      // follow known cards first: cheap, compares with one card only
      for (const t of this.tracks) {
        t.seen = false;
        let g = null, bd = t.w * 0.5;
        for (const x of groups) if (!used.has(x)) {
          const d = Math.hypot(x.c[0] - t.c[0] - t.v[0], x.c[1] - t.c[1] - t.v[1]);
          if (d < bd && x.w > t.w * 0.75 && x.w < t.w * 1.33) { bd = d; g = x; }
        }
        const quads = g ? g.qs.slice() : [];
        if (t.card >= 0) {
          quads.push(t.q, t.q.map(p => [p[0] + t.v[0], p[1] + t.v[1]]));
          let b = { s: -1 };
          for (const q0 of quads) {
            const q = t.flipped && g && g.qs.includes(q0) ? [q0[2], q0[3], q0[0], q0[1]] : q0;
            const s = this.scoreOne(this.embed(this.warp(src, q)), t.card);
            if (s > b.s) b = { s, q };
            if (s > 0.8) break;
          }
          if (b.s > 0.35 && (b.s < ACCEPT - 0.08 || (b.s < 0.7 && (this.frame + t.id) % 8 === 0))) { const r = this.refine(src, b.q, t.card, b.s, [0.04]); b = { s: r.score, q: r.q }; }
          if (b.s > ACCEPT - 0.12) { this.move(t, b.q); t.score = b.s; t.seen = true; if (g) used.add(g); }
        } else if (g) { this.move(t, g.qs[0]); t.qs = g.qs; t.seen = true; used.add(g); }
      }
      for (const g of groups) if (!used.has(g) && !near(g.c, g.w) && !wraps(g)) this.tracks.push(this.make(g.qs));

      const tName = now();
      // name new cards; the longest-waiting first
      const todo = this.tracks.filter(t => t.seen && t.card < 0).sort((a, b) => a.tries - b.tries);
      for (const t of todo) {
        if (now() - tName > budget) break;
        this.vote(t, this.identify(src, t.qs, t.tries % 2 === 1 || opt.thorough)); t.tries++;
      }
      // look in the binder pockets beside each known card
      const known = this.tracks.filter(t => t.card >= 0 && t.seen);
      outer: for (const t of known) for (const [dx, dy] of [[1.08, 0], [-1.08, 0], [0, 1.06], [0, -1.06]]) {
        if (now() - tName > budget) break outer;
        const key = dx + ',' + dy;
        if ((t.looked[key] || 0) > this.frame) continue;
        const q = Engine.rect(t.q, dx, dy, 1 + dx, 1 + dy), c = Engine.center(q), w = Engine.size(q)[0];
        if (q.some(p => p[0] < -w * 0.1 || p[1] < -w * 0.1 || p[0] > W + w * 0.1 || p[1] > H + w * 0.1)) continue;
        const n = near(c, w, t);
        if (n && n.card >= 0) continue;
        t.looked[key] = this.frame + 6;
        const m = this.identify(src, [q], false);
        if (m.ok) {
          const u = n || this.make([m.q]);
          if (!n) { this.tracks.push(u); known.push(u); }
          u.q = m.q; u.c = Engine.center(m.q); u.seen = true; this.vote(u, m);
        }
      }
      // read the letters: unread and unclear cards first, clear ones again now and then or when you move closer
      const px = t => t.w * (opt.small ? opt.shrunk || 1 : zoom);
      const due = t => t.reads < 2 || (t.reads < 6 && Math.abs(t.textV) < 4) || px(t) > t.readPx * 1.25 || this.frame - t.readAt > (Math.abs(t.textV) < 4 ? 15 : 60);
      const line = this.tracks.filter(t => t.card >= 0 && t.seen && due(t)).sort((a, b) => a.readAt - b.readAt);
      const t1 = now(), most = opt.thorough ? 99 : 4; let nRead = 0;
      if (!opt.small) for (const t of line) { if (nRead >= most || (nRead && !opt.thorough && now() - t1 > 80)) break; this.readText(full, zoom, t); nRead++; }
      const tRead = now();
      if (src !== full) src.delete(); full.delete();

      for (const t of this.tracks) t.miss = t.seen ? 0 : t.miss + 1;
      this.tracks = this.tracks.filter(t => t.miss <= (t.card >= 0 ? 5 : 2));
      this.dedupe();
      const ws = this.tracks.filter(t => t.card >= 0).map(t => t.w).sort((a, b) => a - b), mid = ws[ws.length >> 1];
      const cardSized = t => mid && t.w > mid * 0.75 && t.w < mid * 1.33;
      return {
        ms: now() - t0, detectMs: tDet, readMs: nRead ? (tRead - t1) / nRead : 0, w: W, h: H, wantFull: line.length > 0,
        cards: this.tracks.filter(t => t.miss <= 3 && (t.card >= 0 || cardSized(t))).map(t => ({
          id: t.id, q: t.q, score: t.score, card: t.card, same: [...t.same, ...t.twins].slice(0, this.op[t.card] ? 20 : 10), jp: t.isJp, jpSure: t.langSure, text: t.textV, tries: t.tries
        }))
      };
    }

    make(qs) {
      return { id: this.nextId++, q: qs[0], qs, c: Engine.center(qs[0]), w: Engine.size(qs[0])[0], v: [0, 0], card: -1, same: [], score: 0, tries: 0, votes: {}, twins: [], isJp: false, lang: -1, langSure: false, textV: 0, reads: 0, readAt: -1, readPx: 0, lookAt: 0, miss: 0, seen: true, looked: {} };
    }
    move(t, q) {
      const c = Engine.center(q);
      t.v = [(c[0] - t.c[0]) * 0.6, (c[1] - t.c[1]) * 0.6]; t.q = q; t.c = c; t.w = Engine.size(q)[0];
    }
    vote(t, m) {
      if (!m.ok) { t.score = m.score; return; }
      const v = t.votes[m.card] = (t.votes[m.card] || 0) + 1;
      if (m.score >= SURE || v >= 2) {
        t.card = m.card; t.same = m.same; t.twins = m.twins; t.isJp = this.jp[m.card] === 1; t.score = m.score; t.q = m.q; t.c = Engine.center(m.q); t.w = Engine.size(m.q)[0];
        const top = (m.q[0][1] + m.q[1][1]) / 2, bot = (m.q[2][1] + m.q[3][1]) / 2; t.flipped = top > bot;
      }
    }
    dedupe() {
      const T = this.tracks.sort((a, b) => (b.card >= 0) - (a.card >= 0) || b.score - a.score), out = [];
      for (const t of T) if (!out.some(o => Engine.clash(o, t))) out.push(t);
      this.tracks = out;
    }
    // do two outlines claim the same card? A known card also owns the small shapes inside it (its picture box);
    // an unknown big shape owns nothing.
    static clash(o, t) {
      const d = Math.hypot(o.c[0] - t.c[0], o.c[1] - t.c[1]), r = t.w / o.w;
      if (r > 0.62 && r < 1.6) return d < Math.max(o.w, t.w) * 0.45;
      return r <= 0.62 && o.card >= 0 && d < o.w * 0.6;
    }
    reset() { this.tracks = []; }
  }

  Engine.SECOND = true;
  root.CardEngine = Engine;
  if (typeof module === 'object' && module.exports) module.exports = Engine;
})(typeof self !== 'undefined' ? self : globalThis);
