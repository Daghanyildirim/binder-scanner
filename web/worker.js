let engine, boxes;

async function load(name, type, onPart) {
  const r = await fetch(name);
  if (!r.ok) throw new Error(name + ' did not load');
  const out = await r[type]();
  onPart();
  return out;
}

(async () => {
  let n = 0; const part = () => postMessage({ type: 'progress', done: ++n, of: 5 });
  const data = Promise.all([load('cards.json', 'json', part), load('prints.bin', 'arrayBuffer', part), load('proj.bin', 'arrayBuffer', part), load('text.bin', 'arrayBuffer', part)]);
  importScripts('opencv.js', 'engine.js', 'center.js', 'barcode.js', 'box.js');
  let lib = self.cv;
  if (lib instanceof Promise) lib = await lib;
  else if (!lib.Mat) await new Promise(r => { lib.onRuntimeInitialized = r; });
  part();
  const [info, prints, proj, lang] = await data;
  engine = new CardEngine(lib, info, new Int8Array(prints), new Float32Array(proj), new Float32Array(lang));
  postMessage({ type: 'ready' });
})().catch(e => postMessage({ type: 'error', message: String(e.message || e) }));

onmessage = ({ data: m }) => {
  if (m.type === 'reset') { if (engine) engine.reset(); return; }
  if (m.type === 'slab') {
    try { const r = readSlab(m); postMessage({ type: 'slab', job: m.job, ...r }, r.label ? [r.label] : []); }
    catch (e) { postMessage({ type: 'slab', job: m.job, message: String(e.message || e) }); }
    return;
  }
  if (m.type === 'box') { findBox(m); return; }
  if (m.type === 'center') {
    try {
      const r = Centering.measure(engine.cv, engine, CardEngine, new Uint8Array(m.buf), m.w, m.h, m.q), img = r.found ? r.img.buffer : null;
      postMessage({ type: 'center', job: m.job, ...r, img }, img ? [img] : []);
    } catch (e) { postMessage({ type: 'center', job: m.job, found: false, message: String(e.message || e) }); }
    return;
  }
  try {
    const px = new Uint8Array(m.buf);
    let r = engine.process(px, m.w, m.h, m.still ? { thorough: true, budget: 2500 } : { small: m.small, shrunk: m.shrunk });
    if (m.still) for (let i = 0; i < 3; i++) r = engine.process(px, m.w, m.h, { thorough: true, budget: 2500 });
    postMessage({ type: 'result', epoch: m.epoch, ...r });
  } catch (e) {
    postMessage({ type: 'frameError', epoch: m.epoch, message: String(e.message || e) });
  }
};

// a sealed product: which ones look like this? The details of all products only load when they are first needed.
async function findBox(m) {
  try {
    boxes ??= Promise.all(['sealed-1.bin', 'sealed-2.bin'].map(f => fetch(f).then(r => { if (!r.ok) throw new Error(f + ' did not load'); return r.arrayBuffer(); }))).then(p => new Blob(p).arrayBuffer()).then(b => new Boxes(engine.cv, b)).catch(e => { boxes = null; throw e; });
    const b = await boxes, list = m.buf ? b.find(new Uint8Array(m.buf), m.w, m.h).filter(x => x.mid).slice(0, 20).map(x => [x.id, x.n]) : [];
    postMessage({ type: 'box', job: m.job, list });
  } catch (e) { postMessage({ type: 'box', job: m.job, message: String(e.message || e) }); }
}

// a graded card: name the card, then cut out the label that sits above it in the case
function readSlab({ buf, w, h }) {
  const E = CardEngine, cv = engine.cv, full = new cv.Mat(h, w, cv.CV_8UC4); full.data.set(new Uint8Array(buf));
  const zoom = Math.max(1, Math.max(w, h) / 1120), src = new cv.Mat(); cv.resize(full, src, new cv.Size(Math.round(w / zoom), Math.round(h / zoom)), 0, 0, cv.INTER_AREA);
  try {
    engine.detect(src);
    // outlines shaped like a card, and the place of the card inside outlines shaped like a case
    let q = []; const add = (p, bonus) => { if (q.length < 60 && !q.some(o => E.gap(o.q, p) < E.size(p)[0] * 0.02)) q.push({ q: p, bonus }); };
    for (const { q: o } of engine.outlines) { const [a, b] = E.size(o), r = a / b; if (r > 0.64 && r < 0.79) add(o, 0); if (r > 0.52 && r < 0.68) add(E.rect(o, 0.1, 0.268, 0.918, 0.929), 0); }
    for (const c of q) Object.assign(c, engine.search(engine.embed(engine.warp(src, c.q))));
    q.sort((a, b) => b.score - a.score); let best = null;
    for (const c of q.slice(0, 3)) { const m = engine.identify(src, [c.q], false); if (!best || m.score > best.score) best = m; }
    const ok = best && best.score > 0.57 && best.margin > 0.04; let out = { card: -1, same: [] };
    if (ok) {
      const t = engine.make([best.q]); engine.vote(t, { ...best, ok: true }); engine.vote(t, { ...best, ok: true });
      engine.readText(full, zoom, t); engine.readText(full, zoom, t); out = { card: t.card, same: [...t.same, ...t.twins], jp: t.isJp };
    } else {                          // not a card we know: the biggest card-shaped outline still shows where the label is
      const c = q.sort((a, b) => E.size(b.q)[0] - E.size(a.q)[0]).find(c => { const [a, b] = E.size(c.q); return Math.abs(a / b - 63 / 88) < 0.05 && E.center(c.q)[1] > src.rows * 0.4; });
      if (!c) return { found: false }; best = c;
    }
    const W = 1560, H = 740, big = best.q.map(p => [p[0] * zoom, p[1] * zoom]);
    const label = engine.warp(full, E.rect(big, -0.12, -0.46, 1.12, -0.04), W, H, 1);
    const code = Barcode.cert(label, W, H);          // check digit included, so it beats reading the number
    return { found: true, ...out, code, score: best.score, label: label.buffer, w: W, h: H };
  } finally { full.delete(); src.delete(); }
}
