const $ = id => document.getElementById(id);
const video = $('video'), still = $('still'), over = $('over'), ctx = over.getContext('2d');
const grab = document.createElement('canvas'), gctx = grab.getContext('2d', { willReadFrequently: true });
const FULL = 1920, SMALL = 1120;      // full detail is only grabbed when there are letters to read
let wantFull = true, sent = 0;
let info, stream, mode = 'start', busy = false, frozen = false, epoch = 0, ready = false;
let shown = new Map(), frameSize = [1, 1], picked = new Map(), lastMs = 0;
let pickedVer = new Map(), coll = [], cart = [], pageAdds = new Map(), chosen = null, byId = new Map();

// ---------- prices ----------
const ORDER = ['Normal', 'Holofoil', 'Unlimited', 'Unlimited Holofoil', 'Reverse Holofoil', '1st Edition', '1st Edition Holofoil'];
const money = v => '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const value = p => p[0] ?? p[2] ?? p[1];                       // market, else mid, else low
function versions(i) {
  return Object.entries(info.cards[i][5]).filter(([, p]) => value(p) != null)
    .sort((a, b) => (ORDER.indexOf(a[0]) + 99) % 99 - (ORDER.indexOf(b[0]) + 99) % 99);
}
const pickVer = (i, ver) => { const all = versions(i); return all.find(v => v[0] === ver) ?? all[0]; };
function priceOf(i, ver) { const v = pickVer(i, ver); return v ? value(v[1]) : null; }
const asking = (i, ver) => { const v = pickVer(i, ver); return !!v && v[1][0] == null; };
const verName = n => n === 'Normal' ? 'Regular' : n.replace('Edition', 'Ed').replace('Holofoil', 'Holo');
const verOf = t => pickedVer.get(t.id + ':' + cardOf(t));      // the version tapped by hand, if any
   // no recent sales, only asking prices
const isJp = i => !!info.jp[info.cards[i][3]];
const isOp = i => !!info.op[info.cards[i][3]];           // One Piece
const ofOp = e => { const i = byId.get(e.id); return i != null && isOp(i); };
const pickOf = t => picked.get(t.id + ':' + t.card);
const jpTag = t => pickOf(t) != null ? isJp(pickOf(t)) : t.jp;
const wrongLang = t => jpTag(t) !== isJp(cardOf(t));     // the text is in one language, but only the other print is on file
// price colours: [from $, background, text]
const TIERS = [[1000, '#8b3dff', '#fff'], [100, '#1f7bff', '#fff'], [10, '#1fc764', '#04200f'], [1, '#ffd21f', '#231b00'], [0, '#e5383b', '#fff']];
const GREY = [0, '#3a3e47', '#fff'];
const tier = v => TIERS.find(t => v >= t[0]);
function unsure(i, same) {      // could another version of this same-looking card be worth far more or less?
  const all = [...new Set([i, ...same])].filter(k => isJp(k) === isJp(i)).flatMap(k => versions(k).map(v => value(v[1])));
  const lo = Math.min(...all), hi = Math.max(...all);
  return all.length > 1 && hi - lo > 5 && hi > lo * 2;
}

// ---------- engine ----------
const worker = new Worker('worker.js');
worker.onmessage = ({ data: m }) => {
  if (m.type === 'progress') $('go').textContent = `Loading cards… ${Math.round(m.done / m.of * 100)}%`;
  else if (m.type === 'ready') { ready = true; enable(); }
  else if (m.type === 'error') { $('go').textContent = 'Could not load'; $('msg').textContent = m.message + '. Reload the page to try again.'; }
  else if (m.type === 'center') gotCentering(m);
  else if (m.type === 'result') { busy = false; if (m.epoch === epoch) { lastMs = m.ms; wantFull = m.wantFull; take(m); } if (mode === 'live') next(); }
  else if (m.type === 'frameError') { busy = false; console.error(m.message); if (mode === 'live') setTimeout(next, 200); }
};
let cardCount = 0;          // info.cards: the cards the camera knows, then the sealed products
Promise.all([fetch('cards.json').then(r => r.json()), fetch('sealed.json').then(r => r.json()).catch(() => null)]).then(([j, s]) => {
  cardCount = j.cards.length; const off = j.sets.length;
  if (s) { j.sets.push(...s.sets); j.jp.push(...s.jp); j.op.push(...s.op); for (const [id, name, set, prices, code] of s.items) j.cards.push([id, name, '', off + set, '', prices, code]); }
  info = j; enable();
}).catch(() => { $('msg').textContent = 'Card list did not load. Reload the page.'; });
function enable() {
  if (!ready || !info) return;
  byId = new Map(info.cards.map((c, i) => [c[0], i])); coll = load(); cart = load(CARTKEY);
  $('open2').disabled = $('centering').disabled = $('slabs').disabled = false; $('sealed').disabled = info.cards.length === cardCount; startLabels();
  $('go').disabled = $('file').disabled = false; $('go').textContent = 'Start camera';
  window.startCloud?.();
  $('msg').style.color = 'var(--dim)'; $('msg').textContent = `${cardCount.toLocaleString()} cards, prices from ${info.date}`;
}

function send(source, sw, sh, isStill) {
  const small = !isStill && Math.max(sw, sh) > SMALL && ++sent % (wantFull ? 3 : 30) !== 1;   // quick frames in between keep the tags smooth
  const k = Math.min(1, (small ? SMALL : FULL) / Math.max(sw, sh)), w = Math.round(sw * k), h = Math.round(sh * k);
  if (grab.width !== w || grab.height !== h) { grab.width = w; grab.height = h; }
  gctx.drawImage(source, 0, 0, w, h);
  const buf = gctx.getImageData(0, 0, w, h).data.buffer;
  busy = true;
  worker.postMessage({ type: 'frame', buf, w, h, epoch, still: isStill, small, shrunk: Math.min(FULL, Math.max(sw, sh)) / SMALL }, [buf]);
}
function next() {
  if (mode !== 'live' || busy || frozen || !$('coll').hidden) return;
  if (document.hidden || video.readyState < 2) return void setTimeout(next, 150);
  send(video, video.videoWidth, video.videoHeight, false);
}

function take(m) {
  frameSize = [m.w, m.h];
  const seen = new Set();
  for (const c of m.cards) {
    seen.add(c.id);
    const old = shown.get(c.id);
    shown.set(c.id, { ...c, draw: old ? old.draw : c.q.map(p => p.slice()), born: old && old.card === c.card ? old.born : performance.now() });
  }
  for (const id of shown.keys()) if (!seen.has(id)) shown.delete(id);
  newPage();
  summary();
}
const cardOf = t => picked.get(t.id + ':' + t.card) ?? t.card;
function summary() {
  const named = [...shown.values()].filter(t => t.card >= 0);
  const good = named.filter(t => priceOf(cardOf(t), verOf(t)) != null && !asking(cardOf(t), verOf(t)) && !wrongLang(t));
  $('total').textContent = money(good.reduce((s, t) => s + priceOf(cardOf(t), verOf(t)), 0));
  const wait = shown.size - named.length, left = named.length - good.length, jp = named.filter(jpTag).length;
  $('count').textContent = !shown.size ? 'Point at a binder page'
    : `${good.length} card${good.length === 1 ? '' : 's'}` + (jp ? `, ${jp} Japanese` : '') + (left ? `, ${left} without a price` : '') + (wait ? `, ${wait} not sure` : '');
  const left2 = toAdd().length, mine = owned().length;
  $('sell').hidden = !mine; $('sell').textContent = `Sold ${mine}`; $('sell').setAttribute('aria-label', `Mark ${mine} of your cards here as sold`);
  $('add').disabled = !left2;
  $('add').textContent = left2 ? `Add ${left2} card${left2 === 1 ? '' : 's'}` : named.length ? 'Page added' : 'Add page';
  $('open').textContent = `Scans (${cart.length})`;
}

// ---------- drawing ----------
function view() {      // frame pixels -> screen pixels
  const W = over.clientWidth, H = over.clientHeight, [w, h] = frameSize;
  const s = mode === 'photo' ? Math.min(W / w, H / h) : Math.max(W / w, H / h);
  return p => [(p[0] * s) + (W - w * s) / 2, (p[1] * s) + (H - h * s) / 2];
}
function pill(x, y, text, bg, fg, size) {
  ctx.font = `700 ${size}px system-ui,-apple-system,"Segoe UI",sans-serif`;
  const w = ctx.measureText(text).width + size, h = size * 1.75;
  ctx.fillStyle = bg; ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, h * 0.32); else ctx.rect(x - w / 2, y - h / 2, w, h);
  ctx.fill(); ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + size * 0.05);
}
function draw() {
  requestAnimationFrame(draw);
  const dpr = Math.min(devicePixelRatio || 1, 2), W = over.clientWidth, H = over.clientHeight;
  if (over.width !== Math.round(W * dpr) || over.height !== Math.round(H * dpr)) { over.width = Math.round(W * dpr); over.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  if (mode === 'start' || !info) return;
  const map = view();
  const list = [...shown.values()].sort((a, b) => (a.card >= 0) - (b.card >= 0));
  for (const t of list) {
    for (let i = 0; i < 4; i++) for (let k = 0; k < 2; k++) t.draw[i][k] += (t.q[i][k] - t.draw[i][k]) * 0.4;
    const q = t.draw.map(map), cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    const cw = Math.hypot(q[0][0] - q[1][0], q[0][1] - q[1][1]);
    const known = t.card >= 0, i = known ? cardOf(t) : -1, ver = known ? verOf(t) : null, price = known && !wrongLang(t) ? priceOf(i, ver) : null;
    const col = !known || price == null || asking(i, ver) ? GREY : tier(price), big = col[0] >= 100;
    if (!known && t.tries < 3) continue;
    ctx.beginPath(); q.forEach((p, n) => n ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); ctx.lineJoin = 'round';
    ctx.lineWidth = big ? 5 : 2.5; ctx.strokeStyle = known ? col[1] : '#ffffff50'; ctx.stroke();
    if (t.id === chosen) { ctx.lineWidth = 6; ctx.strokeStyle = '#fff'; ctx.stroke(); }
    const size = Math.max(13, Math.min(big ? 26 : 19, cw * (big ? 0.19 : 0.16)));
    if (!known) pill(cx, cy, 'Not sure', '#000a', '#d5d8de', Math.min(size, 14));
    else {
      pill(cx, cy, price == null ? 'No price' : (asking(i, ver) ? 'Asking ' : '') + money(price) + (ver ? (ver.startsWith('1st') ? ' 1st' : '') : unsure(i, t.same) ? ' ?' : ''), col[1], col[2], size);
      if (jpTag(t)) pill(cx, cy - size * 1.75, pickOf(t) != null || t.jpSure ? 'JAPAN' : 'JAPAN ?', '#fff', '#c1121f', Math.max(11, size * 0.72));
      if (t.added) pill(cx, cy + size * 1.7, 'Added', '#0b0c0ee0', '#fff', Math.max(11, size * 0.72));
    }
  }
}
requestAnimationFrame(draw);

// ---------- details ----------
over.addEventListener('click', e => {
  const map = view();
  for (const t of shown.values()) {
    if (t.card < 0) continue;
    const q = t.draw.map(map); let inside = false;
    for (let i = 0, j = 3; i < 4; j = i++)
      if ((q[i][1] > e.offsetY) !== (q[j][1] > e.offsetY) && e.offsetX < (q[j][0] - q[i][0]) * (e.offsetY - q[i][1]) / (q[j][1] - q[i][1]) + q[i][0]) inside = !inside;
    if (inside) return sheet(t);
  }
  closeSheet();
});
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function sheet(t) {
  const i = cardOf(t), c = info.cards[i], box = $('sheet'); box.replaceChildren();
  const x = el('button', '', 'Close'); x.id = 'close'; x.onclick = closeSheet;
  const h = el('h2', '', c[1]); h.id = 'sname';
  box.append(x, h, el('p', 'sub', [isOp(i) ? 'One Piece' : isJp(i) ? 'Japanese' : 'English', info.sets[c[3]], c[2], c[4]].filter(x => x && x !== 'None').join(' · ')));
  chosen = t.id;
  const vs = versions(i), ver = verOf(t), worth = wrongLang(t) || asking(i, ver) ? null : priceOf(i, ver);
  const add = el('button', 'main wide', 'Add to scans' + (worth == null ? '' : ' · ' + money(worth)));
  add.onclick = () => { toast('Added ' + c[1], [put(t)]); closeSheet(); };
  box.append(add);
  const own = coll.filter(e => e.id === c[0] && !e.slab).length;
  if (own) box.append(el('p', 'sub', `You already have ${own} in your collection.`));
  if (wrongLang(t)) box.append(el('p', 'note', jpTag(t) ? 'The text is Japanese, but only the English card is on file. These are English prices.' : 'The text is English, but only the Japanese card is on file. These are Japanese prices.'));
  if (!vs.length) box.append(el('p', 'note', 'TCGplayer has no price for this card.'));
  for (const [name, p] of vs) {
    const r = el(vs.length > 1 ? 'button' : 'div', 'row');
    if (vs.length > 1) { r.setAttribute('aria-pressed', name === pickVer(i, ver)[0]); r.onclick = () => { pickedVer.set(t.id + ':' + i, name); summary(); sheet(t); }; }
    r.append(el('span', '', name === 'Normal' ? 'Regular' : name), el('strong', '', money(value(p)) + (p[0] == null ? ' (asking, no recent sales)' : ''))); box.append(r);
  }
  if (vs.length > 1) box.append(el('p', 'note', (vs.some(v => v[0].startsWith('1st')) ? 'Same card, but the 1st Edition has a small stamp. ' : '') + 'The camera can’t tell these apart, so tap the one you have.'));
  const alts = [...new Set([t.card, ...t.same])].filter(k => k !== i);
  if (alts.length) {
    box.append(el('p', 'note', 'Other printings that look alike. Check the number on the card and tap the right one:'));
    for (const k of alts) {
      const a = info.cards[k], b = el('button', 'alt'), v = priceOf(k);
      b.append(el('span', '', `${isJp(k) ? 'Japanese: ' : ''}${a[1]}, ${info.sets[a[3]]} ${a[2]}`), el('strong', '', v == null ? '–' : money(v)));
      b.onclick = () => { picked.set(t.id + ':' + t.card, k); summary(); sheet(t); };
      box.append(b);
    }
  }
  const link = el('a', '', 'See recent sales on TCGplayer'); link.href = 'https://www.tcgplayer.com/product/' + c[0]; link.target = '_blank'; link.rel = 'noopener';
  box.append(link); box.hidden = false; box.scrollTop = 0;
}
function closeSheet() { $('sheet').hidden = true; chosen = null; }

// ---------- collection (kept on this device only) ----------
// one entry per physical card: { uid, id: TCGplayer number, cond, paid, own: prices typed by hand per condition,
//   wl: the card on file is the other language's print, + name details }
// cart: scanned cards that wait on the Scans tab, same shape. They move to coll once they are bought.
const KEY = 'collection-v1', CARTKEY = 'scans-v1';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); window.changed?.(k); return true; } catch { return false; } };
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function load(from = KEY) {
  const a = read(from, []); if (!Array.isArray(a)) return [];
  return a.filter(e => e && (e.id || e.slab)).flatMap(e => Array.from({ length: Math.max(1, e.n || 1) }, (_, k) => {
    const { n, ...c } = e; return { cond: 'NM', ...c, uid: k || !c.uid ? newId() : c.uid };
  }));
}
function save() {
  if (write(KEY, coll) && write(CARTKEY, cart)) return true;
  toast('Could not save. This browser is blocking storage or is full.'); return false;
}
const size = () => coll.length;
function startLabels() { $('open2').textContent = `Collection (${size()})`; $('open3').hidden = !cart.length; $('open3').textContent = `Scans (${cart.length})`; }
function entry(t) {
  const c = info.cards[cardOf(t)];
  return { uid: newId(), id: c[0], cond: 'NM', ver: verOf(t), wl: wrongLang(t), jp: jpTag(t), name: c[1], set: info.sets[c[3]], num: c[2] };
}
function put(t) {
  const e = entry(t); cart.push(e); t.added = true;
  const k = cardKey(t); pageAdds.set(k, (pageAdds.get(k) || 0) + 1);
  save(); try { navigator.storage?.persist?.(); } catch {}
  summary(); return e;
}

// A card can blink out and come back while you hold the page, so remember what was added from this page,
// not just which outlines. pageAdds: card -> copies added since the page was turned.
const cardKey = t => info.cards[cardOf(t)][0] + (wrongLang(t) ? 'x' : '');
const twinKeys = t => [t.card, ...t.same].flatMap(i => [info.cards[i][0] + '', info.cards[i][0] + 'x']);
const namedNow = () => [...shown.values()].filter(t => t.card >= 0);
function newPage() {
  const now = namedNow(); if (!pageAdds.size || now.length < 2) return;
  if (now.filter(t => pageAdds.has(cardKey(t)) || twinKeys(t).some(k => pageAdds.has(k))).length < now.length / 2) pageAdds.clear();
}
function toAdd() {
  const left = new Map(pageAdds), out = [];
  const use = (t, k) => { const n = left.get(k) || 0; if (n > 0) left.set(k, n - 1); return n > 0; };
  const rest = namedNow().filter(t => !(t.added = use(t, cardKey(t))));
  // the scanner may settle on a look-alike printing after the card was added; that is still the same card
  for (const t of rest) if (!(t.added = twinKeys(t).some(k => use(t, k)))) out.push(t);
  return out;
}
$('add').onclick = () => {
  const list = toAdd(); if (!list.length) return;
  const es = list.map(put);
  toast(`Added ${es.length} card${es.length === 1 ? '' : 's'}`, es);
};

let toastTimer;
function toast(text, undo) {
  const box = $('toast'); box.replaceChildren(el('span', '', text));
  if (undo) {
    const b = el('button', '', 'Undo');
    b.onclick = () => {
      if (typeof undo === 'function') { box.hidden = true; return undo(); }
      for (const e of undo) {
        cart = cart.filter(x => x.uid !== e.uid);
        const k = e.id + (e.wl ? 'x' : ''), n = pageAdds.get(k) || 0; if (n > 1) pageAdds.set(k, n - 1); else pageAdds.delete(k);
      }
      save(); summary(); box.hidden = true;
    };
    box.append(b);
  }
  box.classList.toggle('low', !$('coll').hidden || !$('seal').hidden || !$('slb').hidden); box.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { box.hidden = true; }, 5000);
}

// ---------- prices by condition ----------
// The daily file has one price per card, used for Near Mint. The other conditions are TCGplayer's own prices for that
// condition, looked up card by card through pokemonpricetracker.com with the user's own key. Never estimated.
const CONDS = [['NM', 'Near Mint', '#1f7bff', '#fff'], ['LP', 'Lightly Played', '#1fc764', '#04200f'], ['MP', 'Moderately Played', '#ffd21f', '#231b00'],
  ['HP', 'Heavily Played', '#e5383b', '#fff'], ['DMG', 'Damaged', '#4a1d8f', '#fff']];
const SEALED = ['Sealed', 'Sealed', '#f4ead2', '#2a2210'];
const slabName = e => `${e.slab.co === 'Other' ? 'Graded' : e.slab.co} ${e.slab.grade}`;
const condOf = e => e.slab ? [slabName(e), slabName(e), '#e9b949', '#2a1e00'] : e.sealed ? SEALED : CONDS.find(c => c[0] === e.cond) || CONDS[0];
const CKEY = 'cond-prices-v1', AKEY = 'price-key';
let condPrices = read(CKEY, {}), apiKey = read(AKEY, ''), openCard = null;
const noHelper = location.hostname.endsWith('.github.io');      // plain hosting: there is nothing there to pass a lookup on
const looking = new Set(), trouble = new Map();
const printing = e => { const i = byId.get(e.id); return i == null ? null : pickVer(i, e.ver)?.[0] ?? null; };
const pKey = e => e.id + '|' + (printing(e) || '');

function pickPrices(card, print) {        // { NM: 1.2, LP: 1 } for the right printing, or null
  const vs = card?.priceHistory?.variants || {}, names = Object.keys(vs);
  const name = names.find(n => n.toLowerCase() === (print || '').toLowerCase()) ?? (names.length === 1 ? names[0] : null);
  if (name == null) return null;
  const out = {}, when = {};
  for (const [code, full] of CONDS) {
    const c = vs[name][full]; if (!c) continue;
    const last = [...(c.history || [])].filter(h => h.market > 0).sort((a, b) => a.date < b.date ? 1 : -1)[0];
    const v = c.latestPrice ?? last?.market;
    if (typeof v === 'number' && v > 0) { out[code] = v; when[code] = String(c.latestDate ?? last?.date ?? '').slice(0, 10); }
  }
  return { p: out, d: when };
}
async function lookUp(e) {
  const k = pKey(e); if (noHelper || looking.has(k) || !apiKey || e.wl || ofOp(e)) return false;      // that site only has Pokemon
  looking.add(k); trouble.delete(k); redraw();
  const i = byId.get(e.id), jp = i != null && isJp(i);
  let bad = null, stop = false;
  try {
    const r = await fetch(`lookup?id=${e.id}${jp ? '&jp=1' : ''}`, { headers: { Authorization: 'Bearer ' + apiKey } });
    if (!r.headers.get('X-Lookup')) { bad = 'Automatic prices need the scanner running on your PC. You can still type the price.'; stop = true; }   // e.g. hosted as plain files
    else if (r.status === 401) { bad = 'key'; stop = true; }
    else if (r.status === 429) { bad = 'The free lookups are used up for now. Try again later, or type the price.'; stop = true; }
    else if (r.status === 403) bad = 'The price service refused this lookup.';
    else if (r.status === 404) bad = 'none';
    else if (!r.ok) bad = 'The price service had a problem. Try again later.';
    else {
      const d = (await r.json()).data, card = Array.isArray(d) ? d[0] : d;
      const p = card && String(card.tcgPlayerId ?? e.id) === String(e.id) ? pickPrices(card, printing(e)) : null;
      if (p) { condPrices[k] = { at: Date.now(), ...p }; write(CKEY, condPrices); }
      else bad = 'none';
    }
  } catch { bad = 'Could not reach the price service. Check your internet.'; stop = true; }
  looking.delete(k); if (bad) trouble.set(k, bad);
  redraw(); return !stop;
}
async function refreshConditions() {      // once a day, only for cards that are not Near Mint
  const done = new Set();
  for (const e of [...cart, ...coll]) {
    const k = pKey(e), old = condPrices[k];
    if (e.cond === 'NM' || e.own?.[e.cond] != null || done.has(k) || (old && Date.now() - old.at < 20 * 3600e3)) continue;
    done.add(k); if (!await lookUp(e)) { if (!apiKey || trouble.has(k)) return; }
  }
}
function worthOf(e) {       // today's price in its condition, or null when there is none we can stand behind
  if (e.slab) return e.own?.NM ?? null;          // slabs only have the price typed by hand
  if (e.cond !== 'NM') return e.own?.[e.cond] ?? condPrices[pKey(e)]?.p[e.cond] ?? null;
  const i = byId.get(e.id);
  if (i == null || e.wl || asking(i, e.ver)) return e.own?.NM ?? null;
  return priceOf(i, e.ver) ?? e.own?.NM ?? null;
}
function oldDate(e) {       // 'Nov 14' when the played price in use has not moved for over a week, else null
  const c = condPrices[pKey(e)]; if (e.cond === 'NM' || e.own?.[e.cond] != null || c?.p[e.cond] == null || !c.d?.[e.cond]) return null;
  const t = Date.parse(c.d[e.cond] + 'T12:00:00'); if (!(Date.now() - t > 8 * 86400e3)) return null;
  const y = new Date(t).getFullYear() !== new Date().getFullYear();
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(y ? { year: 'numeric' } : {}) });
}
const noPrice = e => e.sealed || e.slab ? 'No price' : `No ${e.cond} price`;
const many = list => { const s = list.filter(e => e.sealed).length, g = list.filter(e => e.slab).length, n = list.length - s - g; return [n || !(s || g) ? plural(n, 'card') : '', g ? plural(g, 'slab') : '', s ? s + ' sealed' : ''].filter(Boolean).join(', '); };
const askOf = e => { const i = byId.get(e.id); return !e.slab && e.cond === 'NM' && i != null && !e.wl && asking(i, e.ver) ? priceOf(i, e.ver) : null; };
function num(s) {           // "1,250.50", "12,5" and "$12" all work
  s = String(s).replace(/[^\d.,]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const v = parseFloat(s); return isFinite(v) && v >= 0 ? v : null;
}
const sums = () => coll.reduce((s, e) => { const v = worthOf(e); if (v == null) s.none++; else s.total += v; return s; }, { total: 0, none: 0 });

// ---------- collection page ----------
function field(label, placeholder, val) {
  const w = el('label', 'field'), i = el('input'); i.type = 'text'; i.inputMode = 'decimal'; i.autocomplete = 'off'; i.placeholder = placeholder; if (val != null) i.value = val;
  w.append(el('span', '', label), i); return [w, i];
}
function drawer(e) {
  const scan = tab === 'scan', d = e.slab ? slabDrawer(e) : priceDrawer(e), [w, i] = dollars(scan ? 'You pay' : 'Bought for', scan ? payFor(e) : e.paid), line = el('div', 'line edit bought'), b = el('button', 'small', e.slab ? 'Remove slab' : 'Remove card');
  i.onchange = () => { const n = num(i.value); if (n != null) e.paid = n; else if (scan) delete e.paid; save(); setTimeout(redraw, 200); };
  b.setAttribute('aria-label', 'Remove ' + e.name);
  b.onclick = () => {
    if (scan) return dropScans([e], 'Removed ' + e.name);
    const was = coll; coll = coll.filter(x => x.uid !== e.uid); save(); drawCollection(); toast('Removed ' + e.name, () => { coll = was; save(); drawCollection(); });
  };
  line.append(w, b); d.append(line); return d;
}
function priceDrawer(e) {
  const d = el('div', 'drawer'), c = condOf(e), k = pKey(e), v = worthOf(e);
  const pick = el('div', 'conds'); pick.setAttribute('role', 'group'); pick.setAttribute('aria-label', 'Condition');
  for (const [code, full, bg, fg] of CONDS) {
    const b = el('button', 'cond', code); b.style.setProperty('--c', bg); b.style.setProperty('--f', fg);
    b.setAttribute('aria-pressed', code === e.cond); b.setAttribute('aria-label', full);
    b.onclick = () => {
      e.cond = code; save(); drawCollection(); document.querySelector('.cond[aria-pressed=true]')?.focus({ preventScroll: true });
      if (needs(e)) lookUp(e);
    };
    pick.append(b);
  }
  if (!e.sealed) d.append(pick);
  const ci = byId.get(e.id), vs = ci == null || e.wl ? [] : versions(ci);
  if (vs.length > 1) {
    const g = el('div', 'conds vers'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', 'Version');
    for (const [name] of vs) {
      const b = el('button', 'cond', verName(name)); b.style.setProperty('--c', '#fff'); b.style.setProperty('--f', '#101114');
      b.setAttribute('aria-pressed', name === printing(e));
      b.onclick = () => { e.ver = name; if (e.own) delete e.own; save(); drawCollection(); if (needs(e)) lookUp(e); };
      g.append(b);
    }
    d.append(g);
  }
  if (looking.has(k)) { d.append(el('p', 'hint', `Getting the ${c[0]} price…`)); return d; }
  const nm = e.cond === 'NM', got = nm ? null : condPrices[k]?.p[e.cond] ?? null, mine = e.own?.[e.cond] ?? null;
  if (!nm && got == null && mine == null) {
    const why = trouble.get(k);
    if (!nm && (noHelper || ofOp(e))) d.append(el('p', 'hint', `Check the ${c[0]} price on TCGplayer and type it here.`));
    else if (e.cond !== 'NM' && !e.wl && (!apiKey || why === 'key')) {
      const n = el('div', 'setup');
      n.append(el('strong', '', why === 'key' ? 'That key didn’t work' : 'Played prices are off'));
      const steps = el('p', 'hint', why === 'key' ? 'Copy the whole key again and paste it here. ' : 'TCGplayer’s LP, MP, HP and DMG prices come through a free key. Set it once: ');
      const go = el('a', '', why === 'key' ? 'Open the site' : 'get the key'); go.href = 'https://www.pokemonpricetracker.com/' + (why === 'key' ? 'api-keys' : 'sign-up'); go.target = '_blank'; go.rel = 'noopener';
      steps.append(go, why === 'key' ? '' : ', then paste it here.');
      const [w, i] = field('Key', 'Paste key'); i.inputMode = 'text'; i.spellcheck = false; i.autocapitalize = 'off';
      const b = el('button', 'small', 'Turn on'), line = el('div', 'line');
      b.onclick = () => { const s = i.value.trim().replace(/^Bearer\s+/i, ''); if (!s) return i.focus(); apiKey = s; write(AKEY, s); trouble.clear(); i.blur(); lookUp(e).then(ok => ok && refreshConditions()); };
      line.append(w, b); n.append(steps, line); d.append(n);
    } else if (e.cond !== 'NM' && !e.wl) d.append(el('p', 'hint', why && why !== 'none' ? why : `No ${c[0]} price came back for this card.`));
  }
  const url = new URL('https://www.tcgplayer.com/product/' + e.id); if (!e.sealed) url.searchParams.set('Condition', c[1]);
  if (vs.length > 1) url.searchParams.set('Printing', printing(e));
  if (!nm || v == null || mine != null) {
    const [w, i] = field(e.sealed ? 'Your price' : `Your ${c[0]} price`, '0.00', v == null ? null : v.toFixed(2)), u = el('span', 'unit'), line = el('div', 'line edit');
    i.replaceWith(u); u.append(el('b', '', '$'), i);
    const set = n => { e.own = { ...e.own }; if (n == null) delete e.own[e.cond]; else e.own[e.cond] = n; save(); setTimeout(redraw, 200); };      // a moment later, so a tap that ends the typing still lands
    i.onfocus = () => i.select();
    i.onkeydown = ev => { if (ev.key === 'Enter') i.blur(); };
    i.onchange = () => { const n = num(i.value); set(n === got ? null : n); };
    const go = el('a', 'btn go', 'Check on TCGplayer'); go.href = url; go.target = '_blank'; go.rel = 'noopener';
    line.append(w, go); d.append(line);
    if (oldDate(e)) d.append(el('p', 'hint', `This ${c[0]} price is from ${oldDate(e)}. There is nothing newer, so check it before you buy or sell.`));
    if (mine != null && got != null) {
      const b = el('button', 'text', `Use TCGplayer’s price, ${money(got)}`);
      b.onclick = () => { set(null); if (needs(e)) lookUp(e); }; d.append(b);
    }
    return d;
  }
  const a = el('a', '', e.sealed ? 'See it on TCGplayer' : 'See NM on TCGplayer'); a.href = url; a.target = '_blank'; a.rel = 'noopener';
  d.append(a); return d;
}
const needs = e => { const p = condPrices[pKey(e)]; return !noHelper && !ofOp(e) && e.cond !== 'NM' && !!apiKey && p?.p[e.cond] == null && !(p && Date.now() - p.at < 20 * 3600e3); };
// Rebuild the list without anything moving under the finger: the row `hold` keeps its place on screen.
const listBox = () => $(tab === 'scan' ? 'scans' : 'list');
const rowOf = uid => [...listBox().children].find(r => r.dataset.uid === uid);
function drawCollection(hold = openCard) {
  const page = $('coll'), at = page.scrollTop, y = hold && rowOf(hold)?.getBoundingClientRect().top;
  drawTabs(); if (!waiting) drawBackup(); if (tab === 'sold') buildSold(); else if (tab === 'scan') buildScans(); else buildCollection();
  const row = y != null && rowOf(hold);
  page.scrollTop = row ? at + row.getBoundingClientRect().top + page.scrollTop - at - y : at;
}
function toggle(e) {
  const opening = openCard !== e.uid; openCard = opening ? e.uid : null;
  drawCollection(e.uid);
  if (opening) rowOf(e.uid)?.querySelector('.drop').classList.add('grow');
  rowOf(e.uid)?.querySelector('.what').focus({ preventScroll: true });
}
function buildRows(cards) {
  const list = listBox(), scan = tab === 'scan'; list.replaceChildren();
  for (const e of [...cards].reverse()) {         // newest first
    const v = worthOf(e), ask = v == null ? askOf(e) : null, c = condOf(e), open = openCard === e.uid;
    const row = el('li', open ? 'open' : ''), ver = printing(e), top = el('div', 'top'), what = el('button', 'what');
    const price = el('strong', 'tag', v == null && looking.has(pKey(e)) && e.cond !== 'NM' ? '…' : v != null ? money(v) : ask != null ? 'Asking ' + money(ask) : noPrice(e));
    const col = v == null ? GREY : tier(v); price.style.background = col[1]; price.style.color = col[2];
    const chip = el('span', 'chip', c[0]); chip.style.background = c[2]; chip.style.color = c[3]; row.dataset.uid = e.uid;
    const chips = el('span', 'chips'); chips.append(chip); if (ver?.startsWith('1st')) chips.append(el('span', 'chip first', '1st Ed'));
    const old = oldDate(e); if (old) chips.append(el('span', 'aged', 'price from ' + old));
    if ((e.cond !== 'NM' || e.sealed) && e.own?.[e.cond] != null) chips.append(el('span', 'mine', 'your price'));
    what.setAttribute('aria-expanded', open);
    what.append(el('span', 'name', e.name), el('span', 'sub', subOf(e)), chips);
    what.onclick = () => toggle(e);
    const b = el('button', 'small', scan ? 'Bought' : 'Sold'); b.setAttribute('aria-label', `Mark ${e.name} as ${scan ? 'bought' : 'sold'}`);
    b.onclick = scan ? () => askPaid([e]) : () => { if (!sell([e])) return; drawCollection(); toast('Moved to Sold', () => putBack(sold.filter(x => x.uid === e.uid))); };
    const side = el('div', 'money'); const pay = scan ? payFor(e) : e.paid;
    side.append(price, el('span', 'paid', (scan ? 'You pay ' : 'Bought ') + (pay == null ? 'not set' : money(pay))));
    top.append(what, side, b); row.append(top); if (open) { const w = el('div', 'drop'); w.append(drawer(e)); row.append(w); } list.append(row);
  }
}
function buildCollection() {
  buildRows(coll);
  const n = size(), { total, none } = sums();
  $('empty').hidden = n > 0; $('foot').hidden = n === 0;
  $('csum').textContent = money(total);
  $('cnum').textContent = many(coll) + (none ? `, ${none} without a price` : '');
  $('sure').hidden = true; $('wipe').hidden = false;
  drawPaid();
}
let late = false;
const typing = () => document.activeElement?.tagName === 'INPUT' && listBox().contains(document.activeElement);
function redraw() { if ($('coll').hidden || tab === 'sold') return; if (typing()) late = true; else drawCollection(); }
for (const id of ['list', 'scans']) $(id).addEventListener('focusout', () => setTimeout(() => { if (late && !typing()) { late = false; drawCollection(); } }, 150));

const trim = v => String(Math.round(v * 10) / 10);

// ---------- scans: cards waiting to be bought ----------
// What you pay: a price typed on the card, else the percent of its market price. Typing one total fixes a price on every card.
function payFor(e) {
  const v = worthOf(e), p = num(read('pct', '')); if (e.paid != null) return e.paid;
  return v == null || p == null ? null : cents(v * p / 100);
}
function buildScans() {
  buildRows(cart);
  const n = cart.length, known = cart.filter(e => worthOf(e) != null), blank = cart.filter(e => payFor(e) == null).length;
  $('cempty').hidden = n > 0; $('cfoot').hidden = !n;
  $('cmarket').textContent = money(bySum(known, worthOf));
  $('ccount').textContent = many(cart) + (n - known.length ? `, ${n - known.length} without a price` : '');
  $('cnote').textContent = !blank ? '' : blank === n ? 'Type a percent or a total. You can also open a card and type its price.' : `${blank} without a price to pay. Open ${blank === 1 ? 'it' : 'them'} to type one.`;
  $('buyall').textContent = n === 1 ? 'Bought it, add to collection' : `Bought all ${n}, add to collection`;
  const sum = bySum(cart, payFor), mk = bySum(known, worthOf), byHand = cart.some(e => e.paid != null), at = document.activeElement;
  if (at !== $('camt')) $('camt').value = blank === n ? '' : sum.toFixed(2);
  if (at !== $('cpct')) $('cpct').value = !byHand ? read('pct', '') : mk && !blank && known.length === n ? trim(sum / mk * 100) : '';
}
$('cpct').oninput = () => { write('pct', $('cpct').value); $('pct').value = $('cpct').value; for (const e of cart) delete e.paid; save(); buildScans(); };
$('camt').oninput = () => {
  const a = num($('camt').value), known = cart.filter(e => worthOf(e) > 0), list = known.length ? known : cart;
  for (const e of cart) delete e.paid;
  if (a != null) shareOut(a, list.map(e => known.length ? worthOf(e) : 1)).forEach((v, i) => { list[i].paid = v; });
  save(); buildScans();
};
function buy(list, pays) {          // saved in the collection first, so a full phone can never lose a card
  const ids = new Set(list.map(e => e.uid)), was = coll;
  coll = [...coll, ...list.map((e, k) => ({ ...e, paid: pays[k] }))];
  if (!write(KEY, coll)) { coll = was; return toast('Could not save. This browser is blocking storage or is full.'); }
  cart = cart.filter(e => !ids.has(e.uid)); save(); drawCollection(null);
  toast(list.length === 1 ? 'Moved to your collection' : `Moved ${many(list)} to your collection`, () => {
    cart = [...cart, ...list]; if (!write(CARTKEY, cart)) { cart = cart.filter(e => !ids.has(e.uid)); return; }
    coll = coll.filter(e => !ids.has(e.uid)); save(); drawCollection(null);
  });
}
function dropScans(list, text) {      // not buying these; they can be scanned again from the same page
  const was = cart, marks = new Map(pageAdds), ids = new Set(list.map(e => e.uid));
  cart = cart.filter(e => !ids.has(e.uid));
  for (const e of list) { const k = e.id + (e.wl ? 'x' : ''), n = pageAdds.get(k) || 0; if (n > 1) pageAdds.set(k, n - 1); else pageAdds.delete(k); }
  save(); drawCollection(null);
  toast(text, () => { cart = was; pageAdds = marks; save(); drawCollection(null); });
}
$('buyall').onclick = () => { if (cart.length) askPaid([...cart]); };

// Nothing goes into the collection without a bought price: this always asks, filled in with what is typed on the Scans tab.
let asked = null;          // { list, pays }
function askPaid(list) {
  asked = { list, pays: list.map(payFor) }; $('toast').hidden = true;
  const known = list.filter(e => worthOf(e) != null), rest = list.filter(e => worthOf(e) == null), mk = bySum(known, worthOf), now = askedSum(true);
  $('payq').textContent = list.length === 1 ? `What did you pay for ${list[0].name}?` : `What did you pay for ${list.length === cart.length ? 'all ' : ''}${many(list)}?`;
  $('paymk').textContent = known.length ? `Market price ${money(mk)}` + (rest.length ? ` for ${many(known)}` : '') : '';
  $('paycalc').hidden = !known.length;
  $('ppct').value = now == null || !mk ? '' : trim(now / mk * 100); $('pamt').value = now == null ? '' : now.toFixed(2);
  const box = $('payeach'); box.replaceChildren();
  for (const e of rest) {        // no market price, so a percent means nothing: these need their own price
    const k = list.indexOf(e), [w, i] = dollars(list.length === 1 ? 'You paid' : `You paid for ${e.name}`, asked.pays[k]);
    i.oninput = () => { asked.pays[k] = num(i.value); askedCheck(); }; box.append(w);
  }
  askedCheck(); $('pay').hidden = false;
  const first = $('pay').querySelector('.calc:not([hidden]) input, #payeach input'); if ($('payok').disabled) first?.focus();
}
function askedSum(knownOnly) {        // null while any of them is blank
  let s = 0; for (const [k, e] of asked.list.entries()) { if (knownOnly && worthOf(e) == null) continue; if (asked.pays[k] == null) return null; s += asked.pays[k]; }
  return cents(s);
}
function askedCheck() {
  const s = askedSum(), left = asked.list.filter((e, k) => asked.pays[k] == null);
  $('payok').disabled = s == null; $('payok').textContent = s == null ? 'Add to collection' : `Add to collection · ${money(s)}`;
  $('paysay').textContent = s != null ? '' : $('paycalc').hidden || left.every(e => worthOf(e) == null) ? 'Type what you paid to add it.' : 'Type a percent or a price to add it.';
}
const knownAt = () => asked.list.map((e, k) => k).filter(k => worthOf(asked.list[k]) != null);
$('ppct').oninput = () => {
  const p = num($('ppct').value); for (const k of knownAt()) asked.pays[k] = p == null ? null : cents(worthOf(asked.list[k]) * p / 100);
  const s = askedSum(true); $('pamt').value = s == null ? '' : s.toFixed(2); askedCheck();
};
$('pamt').oninput = () => {
  const a = num($('pamt').value), at = knownAt(), w = at.map(k => worthOf(asked.list[k])), mk = w.reduce((s, v) => s + v, 0), each = a == null ? null : shareOut(a, w);
  at.forEach((k, i) => { asked.pays[k] = each ? each[i] : null; }); $('ppct').value = a == null || !mk ? '' : trim(a / mk * 100); askedCheck();
};
$('payno').onclick = () => { $('pay').hidden = true; asked = null; };
$('payok').onclick = () => { if (askedSum() == null) return askedCheck(); const { list, pays } = asked; $('payno').onclick(); buy(list, pays); };
$('pay').onclick = ev => { if (ev.target === $('pay')) $('payno').onclick(); };
$('pay').onkeydown = ev => { if (ev.key === 'Escape') $('payno').onclick(); else if (ev.key === 'Enter' && ev.target.tagName === 'INPUT' && !$('payok').disabled) $('payok').onclick(); };
$('cclear').onclick = () => { if (cart.length) dropScans([...cart], `Cleared ${many(cart)}`); };

// ---------- bought and sold ----------
// sold cards: a collection entry + { mk: market price when it was moved here, price: what is typed for it, sold: final price or null, at: day sold }
const SKEY = 'sold-v1';
const loadSold = () => { const a = read(SKEY, []); return Array.isArray(a) ? a.filter(e => e && (e.id || e.slab) && e.uid) : []; };
let sold = loadSold(), tab = 'coll', openSold = null;
const saveSold = () => write(SKEY, sold) || (toast('Could not save. This browser is blocking storage or is full.'), false);
const pending = () => sold.filter(e => e.sold == null), cents = v => Math.round(v * 100) / 100;
const bySum = (a, f) => a.reduce((s, e) => s + (f(e) ?? 0), 0);
// share a total over cards by their market price, so that it adds up to the cent
function shareOut(total, weights) {
  const all = weights.reduce((s, w) => s + w, 0); let run = 0, given = 0;
  return weights.map((w, i) => { run += all ? w : 1; const upTo = Math.round(total * 100 * run / (all || weights.length)), c = upTo - given; given = upTo; return c / 100; });
}

// bought: the boxes under the collection cover the cards that have no bought price yet
let typedAmt = false;
const unpaid = () => coll.filter(e => e.paid == null && worthOf(e) != null);
const unpaidTotal = () => bySum(unpaid(), worthOf);
function fromPct() { const p = num($('pct').value); typedAmt = false; $('amt').value = p == null ? '' : bySum(unpaid(), e => cents(worthOf(e) * p / 100)).toFixed(2); $('setpaid').disabled = p == null; }
$('pct').value = read('pct', '');
$('pct').oninput = () => { write('pct', $('pct').value); fromPct(); };
$('amt').oninput = () => { const a = num($('amt').value), t = unpaidTotal(); typedAmt = true; $('pct').value = a == null || !t ? '' : trim(a / t * 100); $('setpaid').disabled = a == null; };
$('setpaid').onclick = () => {
  const list = unpaid(), a = num($('amt').value), p = num($('pct').value); if (!list.length || a == null) return;
  const each = typedAmt || p == null ? shareOut(a, list.map(worthOf)) : list.map(e => cents(worthOf(e) * p / 100));
  list.forEach((e, i) => { e.paid = each[i]; }); if (typedAmt) $('pct').value = read('pct', '');
  const ids = new Set(list.map(e => e.uid)); save(); drawCollection();
  toast(`Bought price saved for ${many(list)}`, () => { for (const e of coll) if (ids.has(e.uid)) delete e.paid; save(); drawCollection(); });
};
function drawPaid() {
  const list = unpaid(), n = list.length, blank = coll.filter(e => e.paid == null).length - n, has = coll.filter(e => e.paid != null);
  $('buy').hidden = !n; $('bsum').textContent = has.length ? money(bySum(has, e => e.paid)) : '–';
  $('buyq').textContent = `What did you pay for ${has.length ? n === 1 ? 'the new card' : `the ${n} new cards` : n === 1 ? 'this card' : `these ${n} cards`}?`;
  $('buyn').textContent = `Market price ${money(unpaidTotal())}. Each card gets its share.` + (blank ? ` ${blank} without a market price: open ${blank === 1 ? 'it' : 'them'} to type what you paid.` : '');
  fromPct();
}

// moving cards between the two lists. The new place is saved first, so a full phone can never lose a card.
function sell(list) {
  const was = sold; sold = [...sold, ...list.map(e => ({ ...e, mk: worthOf(e), price: worthOf(e), sold: null }))];
  if (!saveSold()) { sold = was; return false; }
  const ids = new Set(list.map(e => e.uid)); coll = coll.filter(e => !ids.has(e.uid)); return save();
}
function putBack(list) {
  const was = coll, ids = new Set(list.map(e => e.uid));
  coll = [...coll.filter(e => !ids.has(e.uid)), ...list.map(({ mk, price, sold: s, at, ...e }) => e)];
  if (!save()) { coll = was; return; }
  sold = sold.filter(e => !ids.has(e.uid)); saveSold(); drawCollection();
}
function owned() {          // your cards that are in front of the camera now, not counting ones just added from this page
  const left = coll.filter(e => !e.slab), out = [];
  const take = f => { const i = left.findIndex(f); if (i >= 0) out.push(...left.splice(i, 1)); return i >= 0; };
  const now = namedNow().filter(t => !t.added), key = e => e.id + (e.wl ? 'x' : '');
  const rest = now.filter(t => !take(e => key(e) === cardKey(t) && (!verOf(t) || e.ver === verOf(t))) && !take(e => key(e) === cardKey(t)));
  for (const t of rest) { const k = twinKeys(t); take(e => k.includes(key(e))); }
  return out;
}
$('sell').onclick = () => { const list = owned(); if (list.length && sell(list)) openCollection('sold'); };

const subOf = e => [e.jp ? 'Japanese' : '', e.set, e.num, e.slab?.cert ? 'Cert\u00a0' + e.slab.cert : ''].filter(Boolean).join(' · ');
const infoOf = e => {
  const c = condOf(e), chip = el('span', 'chip', c[0]), chips = el('span', 'chips'); chip.style.background = c[2]; chip.style.color = c[3];
  chips.append(chip); if (printing(e)?.startsWith('1st')) chips.append(el('span', 'chip first', '1st Ed'));
  return [el('span', 'name', e.name), el('span', 'sub', subOf(e)), chips];
};
function dollars(label, val) {      // a $ box
  const [w, i] = field(label, '0.00', val == null ? null : val.toFixed(2)), u = el('span', 'unit');
  i.replaceWith(u); u.append(el('b', '', '$'), i); i.onfocus = () => i.select(); i.onkeydown = ev => { if (ev.key === 'Enter') i.blur(); }; return [w, i];
}
const facts = e => `Market ${e.mk == null ? 'unknown' : money(e.mk)} · Bought ${e.paid == null ? 'not set' : money(e.paid)}`;
function soldTotals() {
  const now = pending(), all = bySum(now, e => e.price), mk = bySum(now, e => e.mk), none = now.filter(e => e.price == null).length;
  $('samt').value = now.length > none ? all.toFixed(2) : ''; $('spct').value = mk && !none ? trim(all / mk * 100) : '';
  soldGain();
}
function soldGain() {
  const now = pending(), both = now.filter(e => e.price != null && e.paid != null), gone = now.length - both.length;
  $('sgain').textContent = !both.length ? 'Add a bought price to see your profit.' : `Profit ${signed(bySum(both, e => e.price - e.paid))} before fees` + (gone ? `, not counting ${gone} without a bought or sold price` : '');
}
const spread = prices => { pending().forEach((e, i) => { if (prices[i] !== undefined) e.price = prices[i]; }); saveSold(); $('selling').querySelectorAll('input').forEach((i, n) => { const v = pending()[n].price; i.value = v == null ? '' : v.toFixed(2); }); soldGain(); };
$('spct').oninput = () => {
  const p = num($('spct').value); if (p == null) return; const now = pending();
  spread(now.map(e => e.mk == null ? undefined : cents(e.mk * p / 100))); $('samt').value = bySum(now, e => e.price).toFixed(2);
};
$('samt').oninput = () => {
  const a = num($('samt').value); if (a == null) return; const now = pending(), known = now.some(e => e.mk > 0), mk = bySum(now, e => e.mk);
  spread(shareOut(a, now.map(e => known ? e.mk ?? 0 : 1)).map((v, i) => known && now[i].mk == null ? 0 : v)); $('spct').value = mk ? trim(a / mk * 100) : '';
};
$('ssave').onclick = () => {
  const now = pending(), miss = now.findIndex(e => e.price == null);
  if (miss >= 0) { $('sgain').textContent = `Type what you sold ${now[miss].name} for first.`; $('selling').querySelectorAll('input')[miss].focus(); return; }
  for (const e of now) { e.sold = cents(e.price); e.at = today(); delete e.price; }
  if (saveSold()) { drawCollection(); toast(`Sold ${many(now)} for ${money(bySum(now, e => e.sold))}`, () => { for (const e of now) { const x = sold.find(s => s.uid === e.uid); if (x) { x.price = x.sold; x.sold = null; delete x.at; } } saveSold(); drawCollection(); }); }
};
function buildSold() {
  const now = pending(), old = sold.filter(e => e.sold != null).reverse(), a = $('selling'), b = $('soldlist'); a.replaceChildren(); b.replaceChildren();
  $('sempty').hidden = sold.length > 0; $('snow').hidden = !now.length; $('spast').hidden = !old.length;
  $('sellh').textContent = `Selling now: ${many(now)}`;
  for (const e of now) {
    const row = el('li'), top = el('div', 'top'), what = el('div', 'what'), [w, i] = dollars('Sold for', e.price), back = el('button', 'text', 'Put back');
    i.setAttribute('aria-label', 'Sold price for ' + e.name); back.setAttribute('aria-label', `Put ${e.name} back in the collection`);
    i.oninput = () => { e.price = num(i.value); saveSold(); soldTotals(); }; back.onclick = () => putBack([e]);
    what.append(...infoOf(e)); w.classList.add('sprice'); top.append(what, w);
    const under = el('div', 'under'); under.append(el('span', '', facts(e)), back); row.append(top, under); a.append(row);
  }
  soldTotals();
  for (const e of old) {
    const open = openSold === e.uid, row = el('li', open ? 'open' : ''), top = el('div', 'top'), what = el('button', 'what'), side = el('div', 'money');
    what.append(...infoOf(e)); what.setAttribute('aria-expanded', open); what.onclick = () => { openSold = open ? null : e.uid; drawCollection(null); };
    const g = e.paid == null ? null : e.sold - e.paid, day = new Date(e.at + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    side.append(el('strong', '', money(e.sold)), el('span', 'paid', e.paid == null ? 'Bought not set' : 'Bought ' + money(e.paid)));
    if (g != null) side.append(el('span', 'gain ' + (g < 0 ? 'down' : 'up'), signed(g)));
    what.lastChild.append(el('span', 'mine', 'sold ' + day)); top.append(what, side); row.append(top);
    if (open) {
      const d = el('div', 'drawer'), line = el('div', 'line'), [w1, i1] = dollars('Sold for', e.sold), [w2, i2] = dollars('Bought for', e.paid), acts = el('div', 'line acts');
      i1.onchange = () => { const n = num(i1.value); if (n != null) e.sold = n; saveSold(); setTimeout(drawCollection, 200, null); };
      i2.onchange = () => { const n = num(i2.value); if (n == null) delete e.paid; else e.paid = n; saveSold(); setTimeout(drawCollection, 200, null); };
      const back = el('button', 'small', 'Put back in collection'), del = el('button', 'small', 'Delete');
      back.onclick = () => putBack([e]);
      del.onclick = () => { const was = sold; sold = sold.filter(x => x !== e); saveSold(); drawCollection(null); toast('Deleted ' + e.name, () => { sold = was; saveSold(); drawCollection(null); }); };
      line.append(w1, w2); acts.append(back, del); d.append(el('p', 'hint', `Market price that day: ${e.mk == null ? 'unknown' : money(e.mk)}`), line, acts); row.append(d);
    }
    b.append(row);
  }
  const both = old.filter(e => e.paid != null), left = old.length - both.length, gain = bySum(both, e => e.sold - e.paid);
  $('stotal').textContent = money(bySum(old, e => e.sold)); $('sbought').textContent = both.length ? money(bySum(both, e => e.paid)) : '–';
  $('sprofit').textContent = both.length ? signed(gain) : '–'; $('sprofit').className = both.length ? gain < 0 ? 'down' : 'up' : '';
  $('snote').textContent = 'Before fees and shipping.' + (left ? ` ${left} without a bought price ${left === 1 ? 'is' : 'are'} not in the profit.` : '');
}
function showTab(t) { $('toast').hidden = true; tab = t; openCard = openSold = null; drawCollection(null); $('coll').scrollTop = 0; }
$('tscan').onclick = () => showTab('scan'); $('tcoll').onclick = () => showTab('coll'); $('tsold').onclick = () => showTab('sold');
function drawTabs() {
  const n = pending().length;
  for (const [id, page, t, name, count] of [['tscan', 'scanpage', 'scan', 'Scans', cart.length], ['tcoll', 'collpage', 'coll', 'Collection', size()], ['tsold', 'soldpage', 'sold', 'Sold', n ? n + ' new' : sold.length]]) {
    $(id).setAttribute('aria-pressed', tab === t); $(id).replaceChildren(el('span', '', name), el('small', '', count)); $(page).hidden = tab !== t;
  }
  $('backup').hidden = tab === 'scan';
}

function openCollection(t) {
  tab = t ?? 'coll'; openSold = null; closeSheet(); $('toast').hidden = true; openCard = null; $('coll').hidden = false; drawCollection(); $('coll').scrollTop = 0;
  if (mode === 'live') video.pause();
  if (apiKey) refreshConditions();
}
$('open').onclick = $('open3').onclick = () => openCollection('scan'); $('open2').onclick = () => openCollection();
$('cback').onclick = () => {
  $('coll').hidden = $('toast').hidden = true; summary(); startLabels();
  if (mode === 'live' && !frozen) { video.play().catch(() => {}); next(); }
};
$('wipe').onclick = () => { $('sureText').textContent = `Remove everything in your collection (${many(coll)})? This can’t be undone.`; $('wipe').hidden = true; $('sure').hidden = false; $('no').focus(); };
$('no').onclick = () => { $('sure').hidden = true; $('wipe').hidden = false; };
$('yes').onclick = () => { coll = []; pageAdds.clear(); paidAll = null; save(); drawCollection(); };
addEventListener('storage', e => {
  if (e.key === SKEY) { sold = loadSold(); if (!$('coll').hidden) drawCollection(null); return; }
  if (e.key === KEY || e.key === CARTKEY) { coll = load(); cart = load(CARTKEY); if (!$('coll').hidden) redraw(); else if (info) summary(); } });

// ---------- export ----------
let paidEach = false, paidAll = null;
function result() {          // what the export says about money
  const { total, none } = sums();
  if (!paidEach) return { total, none, paid: paidAll, blank: 0, gain: paidAll == null ? null : total - paidAll };
  const filled = coll.filter(e => e.paid != null), both = filled.filter(e => worthOf(e) != null);
  return { total, none, blank: coll.length - filled.length, paid: filled.length ? filled.reduce((s, e) => s + e.paid, 0) : null,
    gain: both.length ? both.reduce((s, e) => s + worthOf(e) - e.paid, 0) : null };
}
const signed = v => (v < 0 ? '-' : '+') + money(Math.abs(v));
function drawResult() {
  const r = result(), box = $('xsum'); box.replaceChildren();
  const line = (a, b) => { const d = el('div', 'row'); d.append(el('span', '', a), el('strong', '', b)); box.append(d); };
  line('Market value', money(r.total)); line('You paid', r.paid == null ? 'Not filled in' : money(r.paid));
  if (r.gain != null) line('Difference, before fees', signed(r.gain));
  const notes = [r.none ? `${r.none} without a market price` : '', r.blank && r.paid != null ? `${r.blank} without a paid price` : ''].filter(Boolean);
  if (notes.length) box.append(el('p', 'hint', notes.join(', ') + '. Those are left out of the math.'));
}
function drawExport() {
  $('xall').setAttribute('aria-pressed', !paidEach); $('xeach').setAttribute('aria-pressed', paidEach);
  const box = $('xpaid'); box.replaceChildren();
  if (!paidEach) {
    const [w, i] = field(`Total you paid for ${many(coll)}`, '$0.00', paidAll);
    i.oninput = () => { paidAll = num(i.value); drawResult(); }; box.append(w);
  } else for (const e of [...coll].reverse()) {
    const v = worthOf(e), [w, i] = field(`${e.name} (${condOf(e)[0]}${v == null ? '' : ', worth ' + money(v)})`, '$0.00', e.paid);
    w.classList.add('side'); i.oninput = () => { const n = num(i.value); if (n == null) delete e.paid; else e.paid = n; save(); drawResult(); }; box.append(w);
  }
  drawResult();
}
$('xall').onclick = () => { paidEach = false; drawExport(); };
$('xeach').onclick = () => { paidEach = true; drawExport(); };
$('export').onclick = () => { paidEach = coll.some(e => e.paid != null) && paidAll == null; drawExport(); $('exp').hidden = false; $('exp').scrollTop = 0; };
$('xback').onclick = () => { $('exp').hidden = true; drawCollection(); };

const today = () => new Date().toLocaleDateString('en-CA');
const details = e => [ofOp(e) ? 'One Piece' : '', e.jp ? 'Japanese' : e.id ? 'English' : '', e.set, e.num, verLabel(e), e.slab?.cert ? 'cert ' + e.slab.cert : ''].filter(Boolean).join(', ');
const verLabel = e => { const i = byId.get(e.id); return i != null && versions(i).length > 1 ? printing(e).replace('Normal', 'Regular') : ''; };
function asText() {
  const r = result(), L = [`Cards, ${today()}`, ''];
  [...coll].reverse().forEach((e, n) => {
    const v = worthOf(e), ask = v == null ? askOf(e) : null;
    L.push(`${n + 1}. ${e.name}`, `   ${details(e)}`, `   ${condOf(e)[0]}: ${v != null ? money(v) : ask != null ? 'asking ' + money(ask) + ', no recent sales' : 'no price'}` + (oldDate(e) ? ', price from ' + oldDate(e) : e.cond !== 'NM' && e.own?.[e.cond] != null ? ' (my price)' : '') + (paidEach && e.paid != null ? `, paid ${money(e.paid)}` : ''));
  });
  L.push('', `Count: ${many(coll)}`, `Market value: ${money(r.total)}` + (r.none ? ` (${r.none} without a price)` : ''));
  if (r.paid != null) L.push(`Paid: ${money(r.paid)}` + (r.blank ? ` (${r.blank} left blank)` : ''));
  if (r.gain != null) L.push(`Difference before fees: ${signed(r.gain)}`);
  L.push('', `Prices: TCGplayer, ${info.date}`); return L.join('\n');
}
function asSheet() {
  const q = v => { v = v == null ? '' : String(v); if (/^[=+\-@]/.test(v) && isNaN(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const r = result(), f = v => v == null ? '' : v.toFixed(2);
  const rows = [['Name', 'Game', 'Set', 'Number', 'Language', 'Version', 'Condition', 'Cert number', 'Market price', 'Asking price (no recent sales)', 'Paid', 'Difference', 'TCGplayer link']];
  for (const e of [...coll].reverse()) {
    const v = worthOf(e), p = paidEach ? e.paid : null;
    rows.push([e.name, ofOp(e) ? 'One Piece' : e.id ? 'Pokémon' : '', e.set, e.num, e.jp ? 'Japanese' : e.id ? 'English' : '', verLabel(e), condOf(e)[1], e.slab?.cert ?? '', f(v), f(v == null ? askOf(e) : null), f(p), v != null && p != null ? f(v - p) : '', e.slab ? '' : 'https://www.tcgplayer.com/product/' + e.id]);
  }
  rows.push([], ['Total', '', '', '', '', '', '', '', f(r.total), '', f(r.paid), f(r.gain), '']);
  return '\ufeff' + rows.map(x => x.map(q).join(',')).join('\r\n');
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('Copied. Paste it into Notes.'); }
  catch { toast('This browser can’t share or copy. Use the text file instead.'); }
}
$('xshare').onclick = async () => {
  const t = asText(); if (!navigator.share) return copyText(t);
  try { await navigator.share({ text: t }); } catch (e) { if (e.name !== 'AbortError') copyText(t); }
};
async function giveFile(text, name, type) {
  const file = new File([text], name, { type });
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [file] })) {      // phones: "Save to Files", AirDrop, Mail…
    try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = el('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true;
}
$('xtxt').onclick = () => giveFile(asText(), `cards-${today()}.txt`, 'text/plain');
$('xcsv').onclick = () => giveFile(asSheet(), `cards-${today()}.csv`, 'text/csv');

// ---------- backup ----------
// Everything typed or added, in one file. The price key is left out on purpose: backups get shared and mailed around.
const BKEY = 'last-backup', plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const dayName = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
function drawBackup() {
  const b = read(BKEY, null), any = coll.length + sold.length + cart.length > 0;
  $('bsave').disabled = !any; $('bask').hidden = true; $('bbtns').hidden = false;
  $('blast').textContent = me ? cloudLine() : b?.day ? `Last backup: ${dayName(b.day)}, ${plural(b.cards, 'card')} and ${b.sold} sold.` : any ? 'No backup yet. Your cards are saved only in this browser.' : 'Have a backup file? Load it here.';
}
$('bsave').onclick = async () => {
  const day = today(), data = { app: 'binder-scanner', v: 1, day, coll, sold, scans: cart, codes, prices: condPrices, pct: read('pct', '') };
  if (await giveFile(JSON.stringify(data), `binder-backup-${day}.json`, 'application/json')) { write(BKEY, { day, cards: coll.length, sold: sold.length }); drawBackup(); }
};
// Keep only what this app understands, so a damaged or edited file cannot break the lists.
function cleanCards(list, isSold, used) {
  const n = v => typeof v === 'number' && isFinite(v) && v >= 0 ? v : null, t = v => typeof v === 'string' ? v.slice(0, 200) : '';
  return (Array.isArray(list) ? list : []).filter(e => e && Number.isInteger(e.id) && (e.id || e.slab)).map(e => {
    const c = { uid: typeof e.uid === 'string' && e.uid && !used.has(e.uid) ? e.uid : newId(), id: e.id, cond: CONDS.some(k => k[0] === e.cond) ? e.cond : 'NM', wl: !!e.wl, jp: !!e.jp, ...(e.sealed ? { sealed: true, cond: 'NM' } : {}), name: t(e.name), set: t(e.set), num: t(e.num) };
    used.add(c.uid); if (typeof e.ver === 'string') c.ver = e.ver; if (e.slab && typeof e.slab === 'object') { c.cond = 'NM'; c.slab = { co: t(e.slab.co) || 'Other', grade: t(e.slab.grade), cert: t(e.slab.cert) }; } if (n(e.paid) != null) c.paid = e.paid;
    const own = Object.entries(e.own ?? {}).filter(([k, v]) => CONDS.some(x => x[0] === k) && n(v) != null); if (own.length) c.own = Object.fromEntries(own);
    if (isSold) { c.mk = n(e.mk); c.sold = n(e.sold); if (c.sold == null) c.price = n(e.price); else c.at = /^\d{4}-\d\d-\d\d$/.test(e.at) ? e.at : today(); }
    return c;
  });
}
function cleanPrices(p) {
  const out = {}; if (!p || typeof p !== 'object') return out;
  for (const [k, v] of Object.entries(p)) if (v && typeof v.at === 'number' && v.p && typeof v.p === 'object') {
    const good = Object.entries(v.p).filter(([, x]) => typeof x === 'number' && isFinite(x) && x > 0);
    out[k] = { at: v.at, p: Object.fromEntries(good), d: Object.fromEntries(Object.entries(v.d ?? {}).filter(([, x]) => typeof x === 'string')) };
  }
  return out;
}
const keepAll = () => ({ coll, sold, cart, prices: condPrices });
function swapIn(x) {
  const was = keepAll(); ({ coll, sold, cart } = x); condPrices = x.prices;
  if (write(KEY, coll) && write(CARTKEY, cart) && write(SKEY, sold) && write(CKEY, condPrices)) { pageAdds.clear(); drawCollection(null); return true; }
  ({ coll, sold, cart } = was); condPrices = was.prices; write(KEY, coll); write(CARTKEY, cart); write(SKEY, sold); write(CKEY, condPrices);
  drawCollection(null); toast('Could not load it. This browser’s storage is full or blocked.'); return false;
}
let waiting = null;
$('bfile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; let d = null;
  try { d = JSON.parse(await f.text()); } catch {}
  if (d?.app !== 'binder-scanner' || !Array.isArray(d.coll)) return toast('That isn’t a backup from this app.');
  const used = new Set(); waiting = { coll: cleanCards(d.coll, false, used), sold: cleanCards(d.sold, true, used), cart: cleanCards(d.scans, false, used), prices: cleanPrices(d.prices) };
  if (typeof d.pct === 'string') waiting.pct = d.pct;
  waiting.codes = Object.fromEntries(Object.entries(d.codes ?? {}).filter(([k, v]) => /^\d{13}$/.test(k) && Number.isInteger(v)));
  if (!coll.length && !sold.length && !cart.length) return loadBackup();
  $('basktext').textContent = `This backup${/^\d{4}-\d\d-\d\d$/.test(d.day) ? ' from ' + dayName(d.day) : ''} has ${plural(waiting.coll.length, 'card')}, ${waiting.sold.length} sold and ${plural(waiting.cart.length, 'scan')}. It replaces what you have now: ${plural(coll.length, 'card')}, ${sold.length} sold and ${plural(cart.length, 'scan')}.`;
  $('bask').hidden = false; $('bbtns').hidden = true; $('bno').focus();
};
function loadBackup() {
  const was = keepAll(), x = waiting; waiting = null; if (!x || !swapIn(x)) return;
  codes = { ...codes, ...x.codes }; write(CODEKEY, codes);
  if (x.pct != null) { write('pct', x.pct); $('pct').value = x.pct; fromPct(); }
  toast(`Loaded ${plural(x.coll.length, 'card')} and ${x.sold.length} sold`, () => swapIn(was));
}
$('byes').onclick = loadBackup; $('bno').onclick = () => { waiting = null; drawBackup(); };

// ---------- centering ----------
// lines: L R T B = card edges, l r t b = where each border ends, in pixels of the flattened picture (cen.mm per mm)
const LINES = { L: 'Left card edge', R: 'Right card edge', T: 'Top card edge', B: 'Bottom card edge', l: 'Left border', r: 'Right border', t: 'Top border', b: 'Bottom border' };
const upright = k => 'LRlr'.includes(k);
// cen.pic + cen.lines: the flattened card. cen.photo + cen.q: the photo and the card's corners in it.
let cen = null, cenJob = 0, zoomed = { z: 1, x: 0, y: 0 };      // view: zoom, and how far the picture is shifted on screen
const ccv = $('cenpic'), cx2 = ccv.getContext('2d');
const fixing = () => !!cen && cen.mode === 'corners';
function openCentering() { $('cen').hidden = false; $('cen').scrollTop = 0; drawCentering(); }
$('centering').onclick = openCentering;
$('cenback').onclick = () => { $('cen').hidden = true; };
$('cenagain').onclick = () => { cen = null; cenJob++; $('censay').textContent = ''; drawCentering(); $('cen').scrollTop = 0; };
for (const id of ['cenfile', 'cenpick']) $(id).onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  cen = null; const job = ++cenJob; $('censay').textContent = 'Measuring…'; $('censay').classList.remove('warn');
  try {
    const im = await createImageBitmap(f), k = Math.min(1, 2600 / Math.max(im.width, im.height)), c = document.createElement('canvas');
    c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    c.getContext('2d', { willReadFrequently: true }).drawImage(im, 0, 0, c.width, c.height); im.close?.();
    if (job === cenJob) sendCard(c);
  } catch { if (job === cenJob) cenSay('That photo could not be opened. Try taking it again.'); }
};
let cenPhoto = null;
function sendCard(photo, q) {
  cenPhoto = photo; const buf = photo.getContext('2d').getImageData(0, 0, photo.width, photo.height).data.buffer;
  worker.postMessage({ type: 'center', job: ++cenJob, buf, w: photo.width, h: photo.height, q }, [buf]);
}
function cenSay(t) { $('censay').textContent = t; $('censay').classList.add('warn'); }
function gotCentering(m) {
  if (m.job !== cenJob) return;
  $('cenbusy').hidden = true; $('censay').textContent = ''; zoomed = { z: 1, x: 0, y: 0 };
  if (!m.found) {
    if (m.message) { cen = null; drawCentering(); return cenSay('Something went wrong measuring that photo. Try again.'); }
    const w = cenPhoto.width, h = cenPhoto.height, a = Math.min(w * 0.7, h * 0.7 * 63 / 88) / 2, b = a * 88 / 63;
    cen = { mode: 'corners', photo: cenPhoto, q: [[w / 2 - a, h / 2 - b], [w / 2 + a, h / 2 - b], [w / 2 + a, h / 2 + b], [w / 2 - a, h / 2 + b]], lost: true, check: new Set(), sel: null };
    return drawCentering();
  }
  const pic = document.createElement('canvas'); pic.width = m.w; pic.height = m.h;
  pic.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(m.img), m.w, m.h), 0, 0);
  const check = new Set(['l', 'r', 't', 'b'].filter(k => !m.sure[k]));
  cen = { mode: 'lines', photo: cenPhoto, q: m.q, pic, w: m.w, h: m.h, mm: m.mm, lines: m.lines, check, edges: !m.edgeSure, sel: null, far: m.wide < 700 };
  drawCentering();
}
function split() {          // share of the left and of the top border, in percent
  const n = cen.lines, a = n.l - n.L, b = n.R - n.r, c = n.t - n.T, d = n.B - n.b;
  return { x: 100 * a / (a + b), y: 100 * c / (c + d) };
}
function drawCentering() {
  $('censtart').hidden = !!cen; $('cenresult').hidden = !cen; if (!cen) return;
  const fix = fixing(), v = $('cenverdict');
  $('cenbox').hidden = $('cenagain').hidden = $('cennote').hidden = $('cenfix').hidden = fix; $('cendone').hidden = !fix; $('cencancel').hidden = !fix || cen.lost;
  $('cenzout').disabled = zoomed.z <= 1; $('cenzin').disabled = zoomed.z >= 8;
  if (fix) {
    $('cenfar').hidden = $('cenmove').hidden = $('cenhint').hidden = $('cenedge').hidden = true;
    v.className = cen.lost ? 'warn' : ''; v.textContent = (cen.lost ? 'I couldn’t find the card. ' : '') + 'Drag each corner so the lines run along the card’s edges, then tap Done.';
    return paintCard();
  }
  const { x, y } = split(), worst = Math.max(x, 100 - x, y, 100 - y), show = v => { const a = Math.round(v); return [a, 100 - a]; };
  const [l, r] = show(x), [t, b] = show(y);
  $('cenx').textContent = `${l} / ${r}`; $('ceny').textContent = `${t} / ${b}`;
  const wait = cen.edges || cen.check.size > 0;
  $('cenbox').classList.toggle('unsure', wait); $('cenedge').hidden = !cen.edges; $('cenfix').hidden = cen.edges;
  v.className = wait ? 'warn' : worst < 54 ? 'good' : worst <= 56 ? 'warn' : 'bad';
  v.textContent = cen.edges ? 'I’m not sure about the card’s edges. Do the orange lines sit right on them?'
    : wait ? `Check the orange line${cen.check.size > 1 ? 's' : ''}. Tap one, then move it or tap Looks right.`
    : worst < 54 ? 'Within PSA 10’s limit for centering (55/45).' : worst <= 56 ? 'Right at PSA 10’s limit (55/45). Too close to call.' : 'Outside PSA 10’s limit for centering (55/45).';
  $('cenfar').hidden = !cen.far;
  const k = cen.sel; $('cenmove').hidden = !k; $('cenhint').hidden = !!k;
  if (k) {
    $('cenname').textContent = LINES[k]; $('cenless').textContent = upright(k) ? '◀' : '▲'; $('cenmore').textContent = upright(k) ? '▶' : '▼';
    $('cenless').setAttribute('aria-label', upright(k) ? 'Move left' : 'Move up'); $('cenmore').setAttribute('aria-label', upright(k) ? 'Move right' : 'Move down');
    $('cenok').hidden = !cen.check.has(k);
  }
  paintCard();
}
// picture -> screen: x * k + ox, y * k + oy
function place() {
  const W = ccv.clientWidth, H = ccv.clientHeight, src = fixing() ? cen.photo : cen.pic, base = Math.min(W / src.width, H / src.height);
  const clampTo = (v, size, box) => size * zoomed.z <= box ? (box - size * zoomed.z) / 2 : Math.min(0, Math.max(box - size * zoomed.z, v));
  zoomed.x = clampTo(zoomed.x, src.width * base, W); zoomed.y = clampTo(zoomed.y, src.height * base, H);
  return { W, H, src, k: base * zoomed.z, ox: zoomed.x, oy: zoomed.y };
}
function zoomTo(z, px, py) {          // keep the spot at px, py under the finger
  const { k, ox, oy } = place(), old = zoomed.z; z = Math.min(8, Math.max(1, z)); if (z < 1.05) z = 1;
  zoomed = { z, x: px - (px - ox) * z / old, y: py - (py - oy) * z / old };
}
function zoomBy(f) {                  // buttons zoom in on the chosen line or corner
  const { W, H, k, ox, oy } = place(); let p = [W / 2, H / 2];
  if (fixing() && cen.sel != null) p = [cen.q[cen.sel][0] * k + ox, cen.q[cen.sel][1] * k + oy];
  else if (cen.sel) { const up = upright(cen.sel), a = cen.along ?? (up ? cen.h : cen.w) / 2; p = up ? [cen.lines[cen.sel] * k + ox, a * k + oy] : [a * k + ox, cen.lines[cen.sel] * k + oy]; }
  const at = [(p[0] - ox) / k, (p[1] - oy) / k], z = Math.min(8, Math.max(1, zoomed.z * f)), base = k / zoomed.z;
  zoomed = cen.sel != null ? { z, x: W / 2 - at[0] * base * z, y: H / 2 - at[1] * base * z } : (zoomTo(z, ...p), zoomed);
  drawCentering();
}
$('cenzin').onclick = () => zoomBy(2); $('cenzout').onclick = () => zoomBy(0.5);
function paintCard(finger) {
  if (!ccv.clientWidth) return;
  const dpr = Math.min(devicePixelRatio || 1, 3), { W: w, H: h, src, k: s, ox, oy } = place(), g = cx2;
  ccv.width = Math.round(w * dpr); ccv.height = Math.round(h * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.imageSmoothingQuality = 'high'; g.drawImage(src, ox, oy, src.width * s, src.height * s);
  const stroke = (a, b, color, on) => { g.beginPath(); g.moveTo(...a); g.lineTo(...b); if (on) { g.strokeStyle = '#000a'; g.lineWidth = 5; g.stroke(); } g.strokeStyle = color; g.lineWidth = on ? 2.5 : 1.5; g.stroke(); };
  let spot, color;                                                              // what the magnifier shows
  if (fixing()) {
    const P = cen.q.map(p => [p[0] * s + ox, p[1] * s + oy]); color = '#28d7ff';
    P.forEach((p, i) => stroke(p, P[(i + 1) % 4], color));
    P.forEach((p, i) => { g.beginPath(); g.arc(p[0], p[1], i === cen.sel ? 15 : 12, 0, 7); g.fillStyle = '#28d7ff33'; g.fill(); g.strokeStyle = '#fff'; g.lineWidth = i === cen.sel ? 3 : 2; g.stroke(); });
    if (cen.sel == null) return; spot = cen.q[cen.sel];
  } else {
    const paint = k => k < 'a' ? (cen.edges ? '#ff9f1c' : '#28d7ff') : cen.check.has(k) ? '#ff9f1c' : '#22ff7a';
    for (const k of Object.keys(LINES)) { const p = cen.lines[k] * s + (upright(k) ? ox : oy); stroke(upright(k) ? [p, 0] : [0, p], upright(k) ? [p, h] : [w, p], paint(k), k === cen.sel); }
    if (!cen.sel) return;
    const at = cen.along ?? (upright(cen.sel) ? cen.h : cen.w) / 2; spot = upright(cen.sel) ? [cen.lines[cen.sel], at] : [at, cen.lines[cen.sel]]; color = paint(cen.sel);
  }
  if (zoomed.z >= 3 && !fixing()) return;                                             // already close enough
  // magnifier, in the corner away from the finger
  const size = Math.min(150, w * 0.4), z = Math.max(s * 1.6, fixing() ? 63 * 7 / Math.hypot(cen.q[0][0] - cen.q[1][0], cen.q[0][1] - cen.q[1][1]) * 4 : 5 * s), half = size / 2, [mx, my] = spot;
  const f = finger || [mx * s + ox, my * s + oy], X = f[0] > w / 2 ? 8 : w - size - 8, Y = f[1] > h / 2 ? 8 : h - size - 8, to = p => [X + half + (p[0] - mx) * z, Y + half + (p[1] - my) * z];
  g.save(); g.beginPath(); g.rect(X, Y, size, size); g.clip(); g.fillStyle = '#000'; g.fillRect(X, Y, size, size);
  g.drawImage(src, X + half - mx * z, Y + half - my * z, src.width * z, src.height * z);
  if (fixing()) for (const d of [1, 3]) stroke(to(spot), to(cen.q[(cen.sel + d) % 4]), color);
  else if (upright(cen.sel)) stroke([X + half, Y], [X + half, Y + size], color); else stroke([X, Y + half], [X + size, Y + half], color);
  g.restore(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.strokeRect(X, Y, size, size);
}
function moveLine(k, to) {
  const n = cen.lines, gap = 0.2 * cen.mm, mid = upright(k) ? cen.w / 2 : cen.h / 2, end = upright(k) ? cen.w : cen.h;
  const range = { L: [0, n.l - gap], l: [n.L + gap, mid - gap], r: [mid + gap, n.R - gap], R: [n.r + gap, end], T: [0, n.t - gap], t: [n.T + gap, mid - gap], b: [mid + gap, n.B - gap], B: [n.b + gap, end] }[k];
  n[k] = Math.min(range[1], Math.max(range[0], to));
}
// fingers: two pinch and slide; one moves the chosen line or corner, or slides the picture when zoomed in
const fingers = new Map(); let grip = null, pinch = null, lastTap = 0;
const touchAt = e => { const r = ccv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const span = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; };
function hit(p) {
  const { k, ox, oy } = place();
  if (fixing()) { const d = cen.q.map(c => Math.hypot(c[0] * k + ox - p[0], c[1] * k + oy - p[1])), i = d.indexOf(Math.min(...d)); return d[i] < 34 ? i : null; }
  const far = l => Math.abs(cen.lines[l] * k + (upright(l) ? ox - p[0] : oy - p[1])), near = Object.keys(LINES).sort((a, b) => far(a) - far(b))[0];
  return cen.sel && far(cen.sel) < 22 ? cen.sel : far(near) < 22 ? near : null;           // the chosen line keeps its grip when two are close
}
const spotOf = t => fixing() ? cen.q[t].slice() : cen.lines[t];
const letGo = () => { if (grip?.t != null && grip.moved) { if (fixing()) cen.q[grip.t] = grip.at; else cen.lines[grip.t] = grip.at; } grip = null; };
ccv.addEventListener('pointerdown', e => {
  if (!cen) return; e.preventDefault(); const p = touchAt(e); fingers.set(e.pointerId, p);
  try { ccv.setPointerCapture(e.pointerId); } catch {}
  if (fingers.size === 2) { letGo(); pinch = span(); return drawCentering(); }
  if (fingers.size > 2) return;
  const t = hit(p), old = cen.sel, { k, ox, oy } = place();
  // zoomed in, a drag that starts on a line you have not chosen slides the picture; a tap chooses it
  const holdNow = t != null && (fixing() || zoomed.z === 1 || t === old);
  grip = { t: holdNow ? t : null, tap: t, from: p, x: zoomed.x, y: zoomed.y, at: t != null ? spotOf(t) : null, moved: false };
  if (holdNow) { cen.sel = t; if (!fixing()) cen.along = upright(t) ? (p[1] - oy) / k : (p[0] - ox) / k; drawCentering(); paintCard(p); }
});
ccv.addEventListener('pointermove', e => {
  if (!cen || !fingers.has(e.pointerId)) return; const p = touchAt(e); fingers.set(e.pointerId, p);
  if (pinch && fingers.size === 2) {
    const n = span(); zoomTo(zoomed.z * n.d / pinch.d, ...pinch.m); zoomed.x += n.m[0] - pinch.m[0]; zoomed.y += n.m[1] - pinch.m[1]; pinch = n; return drawCentering();
  }
  if (!grip) return;
  if (!grip.moved) { if (Math.hypot(p[0] - grip.from[0], p[1] - grip.from[1]) < 5) return; grip.moved = true; grip.from = p; }      // start from here, so nothing jumps
  const dx = p[0] - grip.from[0], dy = p[1] - grip.from[1];
  if (grip.t == null) { zoomed.x = grip.x + dx; zoomed.y = grip.y + dy; return drawCentering(); }
  const { k } = place(), f = (zoomed.z >= 2 ? 0.8 : fixing() ? 0.6 : 0.4) / k;               // slower than the finger, for fine control
  if (fixing()) cen.q[grip.t] = [Math.min(cen.photo.width + 60, Math.max(-60, grip.at[0] + dx * f)), Math.min(cen.photo.height + 60, Math.max(-60, grip.at[1] + dy * f))];
  else { moveLine(grip.t, grip.at + (upright(grip.t) ? dx : dy) * f); cen.check.delete(grip.t); }
  drawCentering(); paintCard(p);
});
for (const type of ['pointerup', 'pointercancel']) ccv.addEventListener(type, e => {
  const p = fingers.get(e.pointerId); if (!fingers.delete(e.pointerId) || !cen) return;
  if (pinch) { if (fingers.size < 2) pinch = null; grip = null; return drawCentering(); }
  const g = grip; grip = null; if (!g || type === 'pointercancel') return drawCentering();
  if (!g.moved) {
    if (g.tap != null) { cen.sel = g.tap; if (!fixing()) { const { k, ox, oy } = place(); cen.along = upright(g.tap) ? (p[1] - oy) / k : (p[0] - ox) / k; } lastTap = 0; }
    else if (e.timeStamp - lastTap < 320) { if (zoomed.z > 1) zoomed = { z: 1, x: 0, y: 0 }; else zoomTo(3, ...p); lastTap = 0; }      // double tap
    else lastTap = e.timeStamp;
  }
  drawCentering();
});
const nudge = d => { moveLine(cen.sel, cen.lines[cen.sel] + d * 0.03 * cen.mm); cen.check.delete(cen.sel); drawCentering(); };
$('cenless').onclick = () => nudge(-1); $('cenmore').onclick = () => nudge(1);
$('cenok').onclick = () => { cen.check.delete(cen.sel); cen.sel = [...cen.check][0] ?? null; cen.along = null; drawCentering(); };
$('cenyes').onclick = () => { cen.edges = false; drawCentering(); };
let beforeFix = null;
$('cenfix').onclick = $('cenno').onclick = () => { beforeFix = cen; cen = { mode: 'corners', photo: cen.photo, q: cen.q.map(p => p.slice()), check: new Set(), sel: null }; zoomed = { z: 1, x: 0, y: 0 }; drawCentering(); };
$('cencancel').onclick = () => { cen = beforeFix; zoomed = { z: 1, x: 0, y: 0 }; drawCentering(); };
$('cendone').onclick = () => {
  const q = cen.q, turn = q.every((p, i) => { const b = q[(i + 1) % 4], c = q[(i + 2) % 4]; return (b[0] - p[0]) * (c[1] - b[1]) - (b[1] - p[1]) * (c[0] - b[0]) > 0; });
  if (!turn) { $('cenverdict').className = 'warn'; $('cenverdict').textContent = 'The corners are crossed over. Put one on each corner of the card.'; return; }
  $('cenbusy').hidden = false; sendCard(cen.photo, q);
};
addEventListener('resize', () => { if (cen && !$('cen').hidden) paintCard(); });

// ---------- controls ----------
function clear() { epoch++; shown.clear(); picked.clear(); pickedVer.clear(); pageAdds.clear(); worker.postMessage({ type: 'reset' }); closeSheet(); summary(); }
function show(m) {
  mode = m; $('start').hidden = m !== 'start'; $('bar').hidden = m === 'start';
  video.hidden = m !== 'live'; still.hidden = m !== 'photo'; $('freeze').hidden = m !== 'live';
}
$('go').onclick = async () => {
  $('msg').textContent = ''; $('msg').style.color = '';
  if (!navigator.mediaDevices?.getUserMedia) { $('msg').textContent = 'This browser only allows the camera on a secure (https) link.'; return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    video.srcObject = stream; await video.play();
    clear(); frozen = false; $('freeze').textContent = 'Freeze'; show('live'); next();
  } catch (e) {
    $('msg').textContent = e.name === 'NotAllowedError' ? 'Camera access is off. Allow it for this page in your browser settings, then try again.'
      : e.name === 'NotFoundError' ? 'No camera found on this device. You can use a photo instead.' : 'The camera did not start: ' + e.message;
  }
};
$('freeze').onclick = () => {
  frozen = !frozen; $('freeze').textContent = frozen ? 'Resume' : 'Freeze';
  if (frozen) video.pause(); else { video.play(); next(); }
};
$('back').onclick = () => { stream?.getTracks().forEach(t => t.stop()); stream = null; video.srcObject = null; clear(); show('start'); $('msg').textContent = ''; startLabels(); };
// Home from any page, however it was reached: every open page is left the same way its own Back button leaves it
$('gohome').onclick = () => {
  $('exp').hidden = $('cen').hidden = true; if (!$('coll').hidden) $('cback').click(); if (!$('seal').hidden) closeSealed(); if (!$('slb').hidden) closeSlab(); if (!$('clp').hidden) $('clback').click();
  if (mode !== 'start') $('back').click();
};
$('file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const im = await createImageBitmap(f), k = Math.min(1, 2000 / Math.max(im.width, im.height));
    still.width = im.width * k; still.height = im.height * k; still.getContext('2d').drawImage(im, 0, 0, still.width, still.height);
    clear(); show('photo'); $('count').textContent = 'Looking…'; send(still, still.width, still.height, true);
  } catch { $('msg').style.color = ''; $('msg').textContent = 'That photo could not be opened. Try a JPG or PNG.'; }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && mode === 'live' && !frozen && $('coll').hidden) { video.play().catch(() => {}); next(); } });
