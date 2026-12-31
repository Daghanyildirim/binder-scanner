// Reads a grading label: company, grade and cert number. The text reader is Tesseract (web/ocr, Apache 2.0);
// it runs on the device and is only loaded when a slab is scanned.
const Label = (() => {
  let job = null;
  function reader() {
    return job ??= (async () => {
      if (!self.Tesseract) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'ocr/tesseract.min.js'; s.onload = ok; s.onerror = () => no(new Error('The text reader did not load')); document.head.append(s); });
      const at = new URL('ocr/', location.href).href;
      const w = await Tesseract.createWorker('eng', 1, { workerPath: at + 'worker.min.js', corePath: at + 'tesseract-core-simd-lstm.wasm.js', langPath: at.slice(0, -1), workerBlobURL: false });
      await w.setParameters({ tessedit_pageseg_mode: '11', user_defined_dpi: '300' }); return w;
    })().catch(e => { job = null; throw e; });
  }
  // even out shadows and glare: every spot is compared with the paper around it
  function clean(src) {
    const w = src.width, h = src.height, c = document.createElement('canvas'), s = document.createElement('canvas'); c.width = w; c.height = h; s.width = Math.ceil(w / 32); s.height = Math.ceil(h / 32);
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0); const im = g.getImageData(0, 0, w, h), d = im.data, n = w * h, y = new Float32Array(n);
    for (let i = 0; i < n; i++) y[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
    const B = 16, bw = Math.ceil(w / B), bh = Math.ceil(h / B), hi = new Float32Array(bw * bh);
    for (let r = 0; r < h; r++) for (let x = 0; x < w; x++) { const k = (r / B | 0) * bw + (x / B | 0); if (y[r * w + x] > hi[k]) hi[k] = y[r * w + x]; }
    const paper = new Float32Array(bw * bh);          // brightest nearby, then smoothed
    for (let r = 0; r < bh; r++) for (let x = 0; x < bw; x++) { let s = 0, m = 0; for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) { const p = r + a, q = x + b; if (p < 0 || q < 0 || p >= bh || q >= bw) continue; s += hi[p * bw + q]; m++; } paper[r * bw + x] = Math.max(60, s / m); }
    for (let r = 0; r < h; r++) for (let x = 0; x < w; x++) { const i = r * w + x, v = Math.min(255, y[i] / paper[(r / B | 0) * bw + (x / B | 0)] * 255); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; }
    g.putImageData(im, 0, 0); return c;
  }
  const WORDS = [[/PRISTINE/, null], [/GEM ?-?MT|GEMMT/, 10], [/NM ?- ?MT|NMMT|NM\/MINT/, 8], [/EX ?- ?MT|EXMT/, 6], [/VG ?- ?EX|VGEX/, 4], [/GEM ?MINT/, null], [/\bMINT\b/, 9], [/\bNM\b/, 7], [/\bEX\b/, 5], [/\bVG\b/, 3], [/\bGOOD\b/, 2], [/\bPR\b/, 1]];
  const OTHER = [[/PRISTINE|PERFECT/, () => ['10']], [/GEM ?-?(MINT|MT)/, co => co === 'BGS' ? ['9.5', '10'] : ['10', '9.5']], [/N(M|EAR MINT) ?[-\/ ]? ?(MT|MINT) ?\+/, () => ['8.5']], [/N(M|EAR MINT) ?[-\/ ]? ?(MT|MINT)/, () => ['8', '8.5']],
    [/\bMINT ?\+/, () => ['9.5']], [/\bMINT\b/, () => ['9', '9.5']]];
  const GRADE = /^(10|[1-9](?:[.,]5)?)$/;

  function parse(words, color = null) {          // [{ text, conf, x0, y0, x1, y1 }] in label pixels
    const all = words.map(w => ({ ...w, text: w.text.toUpperCase().trim() })).filter(w => w.text), W = Math.max(1, ...all.map(w => w.x1));
    const line = w => all.filter(v => Math.min(v.y1, w.y1) - Math.max(v.y0, w.y0) > 0.5 * Math.min(v.y1 - v.y0, w.y1 - w.y0)).sort((a, b) => a.x0 - b.x0);
    const text = all.map(w => w.text).join(' ');
    const digits = s => s.replace(/[OQ]/g, '0').replace(/[IL|]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/[^\d]/g, '');
    const tag = all.some(w => w.text === 'TAG' && w.conf > 60 && w.x0 < W * 0.4);
    let co = /\b[CG]?CGC\b|CERTIFIED (SPORTS )?GUARANTY|UNIVERSAL GR/.test(text) ? 'CGC' : /\bBGS\b|BECKETT/.test(text) ? 'BGS' : /\bSGC\b/.test(text) ? 'SGC' : /\bPSA\b|GEM ?MT/.test(text) || color === 'PSA' ? 'PSA' : tag ? 'TAG' : color;
    // cert: the longest run of digits, 7 to 10 long, lowest on the label when several fit
    let cert = null, sure = 0;
    for (const w of all) {
      const raw = w.text.replace(/[^A-Z0-9|]/g, ''), n = raw.replace(/\D/g, '').length; if (n < 6 || n < raw.length * 0.75) continue;
      const d = co === 'TAG' && /^[A-Z]\d{7}$/.test(raw) ? raw : digits(raw); if (d.length < 7 || d.length > 10) continue;
      const s = w.conf - (n < raw.length ? 25 : 0) + w.y0 / 50; if (s > sure) { sure = s; cert = { value: d, conf: n < raw.length ? 0 : w.conf, w }; }
    }
    // grade: a number from 1 to 10 standing on its own; on a PSA label it sits right above the cert number, under the grade word
    const found = all.map(w => ({ ...w, g: w.text.replace(/^[^\d]+|[^\d]+$/g, '').replace(',', '.') })).filter(w => GRADE.test(w.g) && w.text.length <= w.g.length + 1 && w !== cert?.w);
    const said = co === 'PSA' ? WORDS.find(([re]) => re.test(all.filter(w => w.x0 > W * 0.55).map(w => w.text).join(' '))) : null;
    // the other companies print the grade big, with a word next to it: the word checks the number
    const hint = co === 'PSA' ? null : OTHER.find(([re]) => re.test(all.filter(w => w.x0 > W * 0.6 || (w.x1 < W * 0.3 && w.y1 - w.y0 < W * 0.05)).map(w => w.text).join(' ')))?.[1](co);
    const big = w => (w.y1 - w.y0), score = w => big(w) + (w.x0 > W * 0.6 || w.x1 < W * 0.3 ? 20 : 0) + (said?.[1] != null && +w.g === said[1] || hint?.includes(w.g) ? 60 : 0) + (cert && w.y1 < cert.w.y0 + 8 && Math.abs(w.x1 - cert.w.x1) < W * 0.08 ? 25 : 0) - (line(w).length > 3 ? 25 : 0);
    const best = found.sort((a, b) => score(b) - score(a))[0]; let grade = best?.g ?? null, gradeSure = false;
    if (said?.[1] != null) { const half = grade && +grade === said[1] + 0.5; if (!grade || (+grade !== said[1] && !half)) { gradeSure = false; grade = String(said[1]); } else gradeSure = true; }
    else if (hint) { if (hint.includes(grade)) gradeSure = true; else { gradeSure = false; grade = hint[0]; } }
    else gradeSure = !!best && best.conf > 80 && best.g !== '1';          // a lone 1 is often a 10 that lost its zero
    if (!grade && /AUTHENTIC\b/.test(text)) grade = 'Authentic';
    if (!co && cert) co = cert.value.length === 10 ? (cert.value.startsWith('00') ? 'BGS' : 'CGC') : null;
    const nums = [...text.matchAll(/#\s*([A-Z]{0,4}\d{1,3}[A-Z]?)\b|\b([A-Z]{0,3}\d{1,3})\/[A-Z]{0,3}\d{2,3}\b/g)].map(m => (m[1] ?? m[2]).replace(/^0+/, ''));
    for (const m of text.matchAll(/\b([A-Z]{1,4}\d{0,2})-(\d{3})\b/g)) nums.push(m[0], m[2].replace(/^0+/, ''));          // One Piece: OP01-001
    return { co, grade, gradeSure, cert: cert?.value ?? null, at: cert?.w ?? null, nums, text };
  }
  const flat = data => (data.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words))).map(x => ({ text: x.text, conf: x.confidence, ...x.bbox }));
  function byColor(canvas) {       // PSA's label has a red frame, CGC's older one a blue header
    const s = document.createElement('canvas'); s.width = 156; s.height = 74; const g = s.getContext('2d'); g.drawImage(canvas, canvas.width * 0.08, canvas.height * 0.12, canvas.width * 0.84, canvas.height * 0.76, 0, 0, 156, 74); const d = g.getImageData(0, 0, 156, 74).data; let n = 0, m = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 110 && d[i] > d[i + 1] * 1.5 && d[i] > d[i + 2] * 1.5) n++; else if (d[i + 2] > 110 && d[i + 2] > d[i] * 1.6) m++;
    return Math.max(n, m) < 156 * 74 * 0.05 ? null : n > m ? 'PSA' : 'CGC';
  }
  function countDigits(page, at) {         // how many separate shapes stand in the number: a check on dropped or doubled digits
    const x = Math.max(0, at.x0 - 4), W = Math.min(page.width, at.x1 + 4) - x, h = at.y1 - at.y0, d = page.getContext('2d').getImageData(x, at.y0, W, h).data; let n = 0, from = -1;
    for (let c = 0; c <= W; c++) { let ink = 0; if (c < W) for (let r = 0; r < h; r++) if (d[(r * W + c) * 4] < 135) ink++; if (ink > h * 0.06) { if (from < 0) from = c; } else if (from >= 0) { if (c - from > h * 0.06) n++; from = -1; } }
    return n;
  }
  async function closer(w, pics, at, letters) {         // the cert number again, on its own, a few ways: single reads drop or double a digit now and then
    const h = at.y1 - at.y0, one = (at.x1 - at.x0) / Math.max(1, at.text.length), out = [];
    await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789' + (letters ? 'ABCDEFGHJKLMNPQRSTUVWXYZ' : '') });
    try {
      for (const [src, tall] of pics) {
        const x = Math.max(0, at.x0 - one * 3.5), y = Math.max(0, at.y0 - h * 0.35), W = Math.min(src.width, at.x1 + one * 1.5) - x, H = Math.min(src.height, at.y1 + h * 0.35) - y;
        const c = document.createElement('canvas'), k = tall / h; c.width = Math.max(40, Math.round(W * k)); c.height = Math.max(20, Math.round(H * k)); const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, x, y, W, H, 0, 0, c.width, c.height);
        out.push((await w.recognize(c)).data.text.split(/\s+/).sort((a, b) => b.length - a.length)[0] ?? '');
      }
      return out;
    } finally { await w.setParameters({ tessedit_pageseg_mode: '11', tessedit_char_whitelist: '' }); }
  }
  let line = Promise.resolve();
  const read = (canvas, code) => line = line.catch(() => {}).then(() => readNow(canvas, code));          // one at a time
  async function readNow(canvas, code) {
    const w = await reader(), page = clean(canvas), { data } = await w.recognize(page, {}, { blocks: true, text: false }), color = byColor(canvas), words = flat(data); let out = parse(words, color);
    if (out.co !== 'PSA' || !out.grade || out.grade === '1') {          // a big grade number is easy to miss at full size: look again at a smaller picture
      const s = document.createElement('canvas'), k = 0.4; s.width = canvas.width * k; s.height = canvas.height * k; const g = s.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(canvas, 0, 0, s.width, s.height);
      const more = flat((await w.recognize(s, {}, { blocks: true, text: false })).data).map(x => ({ ...x, x0: x.x0 / k, y0: x.y0 / k, x1: x.x1 / k, y1: x.y1 / k }));
      const at = out.at; out = parse([...words, ...more.filter(x => x.x0 > canvas.width * 0.6 || x.x1 < canvas.width * 0.35 || !/\d{6}/.test(x.text))], color); if (at) out.at = at;
    }
    out.coded = !!code;
    if (code) out.cert = code;
    else if (out.at) {
      const all = [out.cert, ...await closer(w, [[canvas, 36], [canvas, 48], [page, 48], [page, 36], [canvas, 72]], out.at, out.co === 'TAG')].filter(t => t.length >= 7 && t.length <= (out.co === 'PSA' ? 9 : 10)), n = v => all.filter(t => t === v).length;
      const many = countDigits(page, out.at), fit = all.filter(t => t.length === many); out.count = many; if (fit.length) all.splice(0, all.length, ...fit);
      const best = all.sort((a, b) => n(b) - n(a))[0]; out.cert = best ?? null; out.agree = best ? n(best) : 0;
    }
    return out;
  }
  return { read, parse, clean, warm: () => reader().catch(() => {}) };
})();
if (typeof module !== 'undefined') module.exports = Label;
