// Sealed products: find one by its artwork, barcode or name, then it goes through Scans, Collection and Sold like a card.
// The products sit behind the cards in info.cards (from cardCount on), with a barcode as the 7th value.
const CODEKEY = 'barcodes-v1';
let codes = read(CODEKEY, {});            // barcode -> product you picked for it by hand
let zIndex = null, zCode = null, zStream = null, zBorrowed = false, zRun = 0, zPick = false, zClose = false;
let zPic = null, zNew = null, zJob = 0, zWait = null;       // products that look like the picture; a barcode seen just now that is not on file

const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f’']/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(op|st|eb|prb) (?=\d)/g, '$1').trim();
const SHORT = { etb: 'elite trainer box', upc: 'ultra premium collection', spc: 'super premium collection', pc: 'pokemon center', bb: 'booster box', jp: 'japanese', japan: 'japanese' };
const zAll = () => zIndex ??= info.cards.slice(cardCount).map((c, k) => ({ i: cardCount + k, name: ' ' + plain(c[1]), all: ' ' + plain(`${c[1]} ${info.sets[c[3]]} ${isJp(cardCount + k) ? 'japanese' : 'english'} ${isOp(cardCount + k) ? 'one piece' : 'pokemon'}`) }));
const BULK = / (case|display|set of|bundle case|bulk)( |$)/;
function findSealed(text) {
  const words = plain(text).split(' ').flatMap(w => (SHORT[w] ?? w).split(' ')).filter(w => w && !['and', 'the', 'of'].includes(w));
  const need = words; if (!need.length) return [];
  const bulk = need.some(w => ['case', 'display', 'set'].includes(w));
  let hits = zAll().map(p => ({ ...p, n: need.filter(w => p.all.includes(' ' + w)).length })); const most = Math.max(...hits.map(p => p.n));
  zClose = most < need.length; if (most < need.length / 2) return [];
  hits = hits.filter(p => p.n === most);          // every word, or as many as any product has
  return hits.map(p => {
    const inName = need.filter(w => p.name.includes(' ' + w)).length, extra = p.name.split(' ').length - need.length;
    return { i: p.i, s: inName * 3 - extra * 0.35 - (!bulk && BULK.test(p.name) ? 4 : 0) + (priceOf(p.i) != null ? 3 : 0) };
  }).sort((a, b) => b.s - a.s || a.i - b.i).map(p => p.i);
}
function byCode(code) {                   // the one you picked before comes first, cases and sets last
  const list = []; for (let i = cardCount; i < info.cards.length; i++) if (info.cards[i][6] === code) list.push(i);
  const rank = i => (BULK.test(' ' + plain(info.cards[i][1])) ? 2 : 0) + (priceOf(i) == null ? 1 : 0); list.sort((a, b) => rank(a) - rank(b));
  const own = byId.get(codes[code]); return own == null ? list : [own, ...list.filter(i => i !== own)];
}

function drawSealed() {
  const text = $('zfind').value, box = $('zlist'), hits = zPic ?? (zCode && !zPick ? byCode(zCode) : []), known = hits.length ? hits : null;
  const list = known ?? findSealed(text), SHOW = 30; box.replaceChildren();
  $('zscans').textContent = `Scans (${cart.length})`;
  const wrong = $('zwrong'); wrong.hidden = !known;
  $('zsay').textContent = zPic ? zPic.length > 1 ? 'These look alike. Add the one you have.' : 'Found this one. Check that the name fits.' : known ? known.length > 1 ? `${known.length} products use this barcode. Add the one you have.` : 'Found it.'
    : zPick ? zCode ? 'Search for the right product and tap Add. Next time this barcode finds it.' : 'Search for the right product by name.' : zCode && !(text.trim() && !list.length) ? 'I don’t know this barcode yet. Search for the product and tap Add. Next time the scan finds it.'
    : !text.trim() ? '' : !list.length ? 'Nothing found. Try fewer words, like the set name.' : zClose ? 'No exact match. These are the closest.' : list.length > SHOW ? `${list.length} found. Add a word to narrow it down.` : '';
  for (const i of list.slice(0, SHOW)) {
    const c = info.cards[i], v = asking(i) ? null : priceOf(i), ask = v == null ? priceOf(i) : null, row = el('li'), top = el('div', 'top'), what = el('div', 'what'), pic = el('img', 'zpic');
    pic.src = `https://tcgplayer-cdn.tcgplayer.com/product/${c[0]}_200w.jpg`; pic.alt = ''; pic.loading = 'lazy'; pic.referrerPolicy = 'no-referrer'; pic.onerror = () => { pic.removeAttribute('src'); };
    what.append(el('span', 'name', c[1]), el('span', 'sub', [isOp(i) ? 'One Piece' : isJp(i) ? 'Japanese' : '', info.sets[c[3]]].filter(Boolean).join(' · ')));
    const price = el('strong', 'tag', v != null ? money(v) : ask != null ? 'Asking ' + money(ask) : 'No price'), col = v == null ? GREY : tier(v); price.style.background = col[1]; price.style.color = col[2];
    const n = cart.filter(e => e.id === c[0]).length, add = el('button', 'small', n ? `Add (${n})` : 'Add'); add.setAttribute('aria-label', `Add ${c[1]} to scans` + (n ? `, ${n} added` : ''));
    add.onclick = () => addSealed(i);
    const line = el('div', 'zline'); line.append(price); what.append(line); top.append(pic, what, add); row.append(top);
    const mine = coll.filter(e => e.id === c[0]);
    if (mine.length) {
      const under = el('div', 'under'), b = el('button', 'text', 'Sold one'); b.setAttribute('aria-label', `Mark one ${c[1]} as sold`);
      b.onclick = () => { if (sell([mine[0]])) { closeSealed(); openCollection('sold'); } };
      under.append(el('span', '', `${mine.length} in your collection`), b); row.append(under);
    }
    box.append(row);
  }
}
function addSealed(i) {
  const c = info.cards[i], e = { uid: newId(), id: c[0], cond: 'NM', sealed: true, wl: false, jp: isJp(i), name: c[1], set: info.sets[c[3]], num: '' };
  cart.push(e); if (!save()) { cart = cart.filter(x => x !== e); return; }
  try { navigator.storage?.persist?.(); } catch {}
  const was = { ...codes }, code = zCode; if (code && (zPick || !byCode(code).length)) { codes[code] = c[0]; write(CODEKEY, codes); zPick = false; }
  drawSealed();
  toast('Added ' + c[1], () => { cart = cart.filter(x => x.uid !== e.uid); save(); if (code) { codes = was; write(CODEKEY, codes); } drawSealed(); });
}
$('zfind').oninput = () => { if (!$('zcam').hidden) { zCode = zNew; stopScan(); } zPic = null; if (zCode && byCode(zCode).length && !zPick) zCode = null; drawSealed(); $('seal').scrollTop = 0; };
$('zfind').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
$('zwrong').onclick = () => { zPick = true; zPic = null; $('zfind').value = ''; drawSealed(); $('zfind').focus(); };

// ---------- camera: artwork and barcode at the same time ----------
const zv = $('zvideo'), zcan = document.createElement('canvas'), zx = zcan.getContext('2d', { willReadFrequently: true });
function stopScan() {
  zRun++; zNew = null; $('zcam').hidden = true; $('zphoto').hidden = $('zhint').hidden = false; $('zscan').textContent = 'Scan'; zv.srcObject = null;
  if (zStream && !zBorrowed) zStream.getTracks().forEach(t => t.stop()); zStream = null;
}
$('zscan').onclick = async () => {
  if (!$('zcam').hidden) { zCode = zNew; stopScan(); return drawSealed(); }
  if (!navigator.mediaDevices?.getUserMedia) { $('zsay').textContent = 'This browser only allows the camera on a secure (https) link.'; return; }
  const run = ++zRun; zCode = zPic = zNew = null; zPick = false; $('zfind').value = ''; $('zfind').blur(); drawSealed(); $('zcam').hidden = false; $('zphoto').hidden = $('zhint').hidden = true; $('zscan').textContent = 'Stop scanning'; $('zlive').textContent = 'Getting ready…';
  try {
    const s = stream ?? await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (run !== zRun) { if (s !== stream) s.getTracks().forEach(t => t.stop()); return; }
    zStream = s; zBorrowed = s === stream; zv.srcObject = s; await zv.play(); look(run, null); watchBox(run);
  } catch (e) {
    if (run !== zRun) return; stopScan();
    $('zsay').textContent = e.name === 'NotAllowedError' ? 'Camera access is off. Allow it for this page in your browser settings, or search by name.' : 'The camera did not start. You can search by name.';
  }
};
function look(run, before) {
  if (run !== zRun) return; let code = null;
  if (!document.hidden && zv.readyState >= 2 && zv.videoWidth) {          // only the part that shows on screen
    const vw = zv.videoWidth, vh = zv.videoHeight, k = Math.max(zv.clientWidth / vw, zv.clientHeight / vh), w = zv.clientWidth / k, h = zv.clientHeight / k, s = Math.min(1, 1280 / w);
    zcan.width = Math.round(w * s); zcan.height = Math.round(h * s); zx.drawImage(zv, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, zcan.width, zcan.height);
    code = Barcode.read(zx.getImageData(0, 0, zcan.width, zcan.height).data, zcan.width, zcan.height);
    if (code && code === before) {                                        // two frames in a row have to agree
      if (byCode(code).length) return gotCode(code);
      if (zNew !== code) { zNew = code; $('zlive').textContent = 'New barcode. Now show me the front.'; }          // the artwork names it, and Add remembers the barcode
    }
  }
  setTimeout(look, 90, run, code ?? before);
}
function gotCode(code) {
  stopScan(); try { navigator.vibrate?.(60); } catch {}
  zCode = code; zPic = null; zPick = false; $('zfind').value = ''; drawSealed(); $('seal').scrollTop = 0;
}

// ---------- artwork ----------
function askBox(c) {                      // no picture: only get the worker ready
  return new Promise(ok => {
    const job = ++zJob, buf = c ? c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data.buffer : null;
    zWait?.ok({ list: [] }); zWait = { job, ok }; worker.postMessage({ type: 'box', job, buf, w: c?.width, h: c?.height }, buf ? [buf] : []);
  });
}
worker.addEventListener('message', ({ data: m }) => { if (m.type === 'box' && zWait?.job === m.job) { const { ok } = zWait; zWait = null; ok(m); } });
const LOOKS = 900, FEW = 10;              // size of the picture to compare; details that have to match
function alike(views) {                   // the products that fit best over the last views, best first
  const sum = new Map(); for (const v of views) for (const [id, n] of v) sum.set(id, (sum.get(id) || 0) + n);
  const all = [...sum].filter(([id]) => byId.has(id)).sort((a, b) => b[1] - a[1]); return all.filter(p => p[1] >= all[0][1] * 0.45).slice(0, 8).map(p => byId.get(p[0]));
}
async function watchBox(run) {
  const can = document.createElement('canvas'), r = await askBox(null); if (run !== zRun) return; let views = [];
  if (r.message) { console.error(r.message); $('zlive').textContent = 'Show me the barcode'; return; }          // artwork did not load: barcodes still work
  if (!zNew) $('zlive').textContent = 'Show the front, or the barcode';
  while (run === zRun) {
    if (document.hidden || zv.readyState < 2 || !zv.videoWidth) { await new Promise(r => setTimeout(r, 150)); continue; }
    const vw = zv.videoWidth, vh = zv.videoHeight, k = Math.max(zv.clientWidth / vw, zv.clientHeight / vh), w = zv.clientWidth / k, h = zv.clientHeight / k, s = LOOKS / Math.max(w, h);
    can.width = Math.round(w * s); can.height = Math.round(h * s); can.getContext('2d', { willReadFrequently: true }).drawImage(zv, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, can.width, can.height);
    const { list, message } = await askBox(can); if (run !== zRun) return; if (message) console.error(message);
    if (list?.[0]?.[1] >= FEW) {
      const same = v => { const p = v.find(p => p[0] === list[0][0]); return p && p[1] >= v[0][1] * 0.5; };
      views = views.filter(same).slice(-3); views.push(list); const found = views.length >= 2 ? alike(views) : [];
      if (found.length) return gotBox(found, zNew);           // two views have to agree
    }
    await new Promise(r => setTimeout(r, 60));
  }
}
function gotBox(list, code) {
  stopScan(); try { navigator.vibrate?.(60); } catch {}
  zCode = code; zPic = list; zPick = false; $('zfind').value = ''; drawSealed(); $('seal').scrollTop = 0;
}
$('zfile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; stopScan(); const run = zRun; zCode = zPic = null; zPick = false; $('zfind').value = ''; drawSealed(); $('zsay').textContent = 'Looking…';
  try {
    const im = await createImageBitmap(f), draw = side => { const k = side / Math.max(im.width, im.height), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d', { willReadFrequently: true }).drawImage(im, 0, 0, c.width, c.height); return c; };
    const big = draw(Math.min(1600, Math.max(im.width, im.height))), code = Barcode.read(big.getContext('2d').getImageData(0, 0, big.width, big.height).data, big.width, big.height);
    if (code && byCode(code).length) return gotCode(code);
    const views = []; for (const side of [LOOKS, 640]) { const r = await askBox(draw(side)); if (run !== zRun) return; if (r.message) throw new Error(r.message); if (r.list[0]?.[1] >= FEW) views.push(r.list); }
    im.close?.(); const found = views.length ? alike(views) : []; if (found.length) return gotBox(found, code); if (code) return gotCode(code);
    $('zsay').textContent = 'I couldn’t tell from that photo. Fill the picture with the front of one product, or search by name.';
  } catch (err) { console.error(err); if (run === zRun) $('zsay').textContent = 'That photo could not be read. Try again, or search by name.'; }
};

// ---------- open and close ----------
function openSealed() { $('toast').hidden = true; zCode = zPic = null; zPick = false; $('zfind').value = ''; $('seal').hidden = false; $('seal').scrollTop = 0; drawSealed(); }
function closeSealed() { stopScan(); $('seal').hidden = $('toast').hidden = true; startLabels(); if (!$('coll').hidden) drawCollection(null); }
$('sealed').onclick = $('cseal').onclick = openSealed; $('zback').onclick = closeSealed;
$('zscans').onclick = () => { closeSealed(); openCollection('scan'); };
document.addEventListener('visibilitychange', () => { if (document.hidden && !$('zcam').hidden) stopScan(); });
