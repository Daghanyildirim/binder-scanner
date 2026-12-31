// Recognises a sealed product by its artwork: small details of the picture are compared with sealed-1.bin and sealed-2.bin
// (made by build/build_sealed.py), and only count when they also sit in the right places next to each other.
(function (root) {
  const pop = v => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };

  class Boxes {
    constructor(cv, buf) {
      this.cv = cv; const [n, words, total] = new Uint32Array(buf, 0, 4); let at = 16;
      this.n = n; this.words = words;
      this.ids = new Uint32Array(buf, at, n); at += n * 4;
      const counts = new Uint16Array(buf, at, n); at += n * 2; at += (4 - at % 4) % 4;
      this.W = new Uint32Array(buf, at, words * 8); at += words * 32;
      this.D = new Uint32Array(buf, at, total * 8); at += total * 32;
      const word = new Uint16Array(buf, at, total); at += total * 2;
      this.x = new Uint8Array(buf, at, total); this.y = new Uint8Array(buf, at + total, total); this.a = new Uint8Array(buf, at + total * 2, total);
      this.from = new Uint32Array(n + 1); for (let i = 0; i < n; i++) this.from[i + 1] = this.from[i] + counts[i];
      this.of = new Uint16Array(total); for (let i = 0; i < n; i++) this.of.fill(i, this.from[i], this.from[i + 1]);
      // which details belong to each word
      this.start = new Uint32Array(words + 1); for (const w of word) this.start[w + 1]++; for (let i = 0; i < words; i++) this.start[i + 1] += this.start[i];
      const next = this.start.slice(); this.list = new Uint32Array(total); for (let i = 0; i < total; i++) this.list[next[word[i]]++] = i;
    }
    far(A, i, B, j) { let s = 0; for (let k = 0; k < 8; k++) s += pop(A[i + k] ^ B[j + k]); return s; }

    details(rgba, w, h) {
      const cv = this.cv, src = new cv.Mat(h, w, cv.CV_8UC4), g = new cv.Mat(), none = new cv.Mat(), k = new cv.KeyPointVector(), d = new cv.Mat();
      src.data.set(rgba); cv.cvtColor(src, g, cv.COLOR_RGBA2GRAY);
      this.orb ??= new cv.ORB(Boxes.DETAILS);
      this.orb.detectAndCompute(g, none, k, d);
      const n = d.rows, D = new Uint32Array(n * 8), p = []; if (n) new Uint8Array(D.buffer).set(d.data);
      for (let i = 0; i < n; i++) { const q = k.get(i); p.push([q.pt.x, q.pt.y, q.angle / 360 * 256]); }
      [src, g, none, k, d].forEach(m => m.delete());
      return { n, D, p };
    }

    find(rgba, w, h, skip = -1) {      // -> [{id, n, mid}] best first; n = details that match and sit right, mid = near the middle of the frame
      const f = this.details(rgba, w, h), { D, x, y, a, W, of, list, start } = this, V = new Float32Array(this.n), got = new Map();
      const best = [];
      for (let q = 0; q < f.n; q++) {
        // the three closest words, then every detail filed under them
        let w0 = -1, w1 = -1, w2 = -1, d0 = 999, d1 = 999, d2 = 999;
        for (let i = 0; i < this.words; i++) {
          const s = this.far(f.D, q * 8, W, i * 8);
          if (s < d0) { d2 = d1; w2 = w1; d1 = d0; w1 = w0; d0 = s; w0 = i; } else if (s < d1) { d2 = d1; w2 = w1; d1 = s; w1 = i; } else if (s < d2) { d2 = s; w2 = i; }
        }
        got.clear();
        for (const i of [w0, w1, w2]) if (i >= 0) for (let k = start[i]; k < start[i + 1]; k++) {
          const t = list[k], s = this.far(f.D, q * 8, D, t * 8);
          if (s < Boxes.NEAR) { const o = of[t], b = got.get(o); if (b === undefined || s < b) got.set(o, s); }
        }
        if (got.size) { const rare = Math.log(1 + this.n / got.size); for (const [o, s] of got) V[o] += rare * rare * (1 - s / 90); }       // a logo on 500 products says little
      }
      if (skip >= 0) V[skip] = 0;
      const top = Array.from(V.keys()).sort((i, j) => V[j] - V[i]).slice(0, Boxes.CHECK);
      for (const o of top) { if (!V[o]) break; const r = this.check(f, o, w, h); if (r.n >= 6) best.push({ id: this.ids[o], votes: V[o], ...r }); }
      return best.sort((i, j) => j.n - i.n);
    }

    check(f, o, w, h) {                // compare all details with one product, then see which fit one flat view of it
      const { D, x, y, a, from } = this, A = [], B = [], turn = new Float32Array(16), pairs = [];
      for (let q = 0; q < f.n; q++) {
        let d0 = 999, d1 = 999, t0 = -1;
        for (let t = from[o]; t < from[o + 1]; t++) { const s = this.far(f.D, q * 8, D, t * 8); if (s < d0) { d1 = d0; d0 = s; t0 = t; } else if (s < d1) d1 = s; }
        if (d0 < Boxes.NEAR + 6 && d0 < d1 * 0.86) { const r = (f.p[q][2] - a[t0] + 512) & 255; pairs.push([q, t0, r]); turn[r >> 4]++; }
      }
      let r = 0, most = 0; for (let i = 0; i < 16; i++) { const s = turn[i] + turn[(i + 1) & 15] + turn[(i + 15) & 15]; if (s > most) { most = s; r = i; } }
      const seen = new Set();
      for (const [q, t, v] of pairs) { const d = ((v >> 4) - r + 24) % 16 - 8; if (Math.abs(d) <= 1) { A.push(x[t], y[t]); B.push(f.p[q][0], f.p[q][1]); } }
      const n = A.length / 2; if (n < 6) return { n: 0 };
      const cv = this.cv, a1 = cv.matFromArray(n, 1, cv.CV_32FC2, A), b1 = cv.matFromArray(n, 1, cv.CV_32FC2, B), mask = new cv.Mat();
      const H = cv.findHomography(a1, b1, cv.RANSAC, Math.max(w, h) * 0.009, mask, 600, 0.995); let k = 0, quad = null;
      if (H.rows === 3) {
        const m = H.data64F, at = (u, v) => { const z = m[6] * u + m[7] * v + m[8]; return [(m[0] * u + m[1] * v + m[2]) / z, (m[3] * u + m[4] * v + m[5]) / z, z]; };
        let l = 255, t = 255, rr = 0, bb = 0;
        for (let i = 0; i < n; i++) if (mask.data[i]) { const key = A[i * 2] * 256 + A[i * 2 + 1]; if (seen.has(key)) continue; seen.add(key); k++; l = Math.min(l, A[i * 2]); rr = Math.max(rr, A[i * 2]); t = Math.min(t, A[i * 2 + 1]); bb = Math.max(bb, A[i * 2 + 1]); }
        // the fit has to be a believable view: not folded over, not squashed
        const c = [at(l, t), at(rr, t), at(rr, bb), at(l, bb)], cross = (p, q, s) => (q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]);
        const s = c.map((p, i) => cross(p, c[(i + 1) % 4], c[(i + 2) % 4])), sx = Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) / (rr - l || 1), sy = Math.hypot(c[3][0] - c[0][0], c[3][1] - c[0][1]) / (bb - t || 1);
        if (c.some(p => p[2] * c[0][2] <= 0) || s.some(v => v <= 0) || sx / sy > 2.6 || sy / sx > 2.6) k = 0;
        quad = c.map(p => [p[0], p[1]]);
      }
      [a1, b1, mask, H].forEach(m => m.delete());
      const mid = quad && [0, 1].every(i => { const c = quad.reduce((s, p) => s + p[i], 0) / 4 / (i ? h : w); return c > 0.2 && c < 0.8; });
      return { n: k, mid };
    }
  }
  Boxes.DETAILS = 900; Boxes.NEAR = 58; Boxes.CHECK = 30;
  root.Boxes = Boxes;
  if (typeof module === 'object' && module.exports) module.exports = Boxes;
})(typeof self !== 'undefined' ? self : globalThis);
