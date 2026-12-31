// Graded cards (slabs), for inventory: read the card, grade and cert number, ask what was paid, then straight into the collection.
// No market prices here. A slab in the collection only has the price typed for it by hand.
const COS = ['PSA', 'CGC', 'BGS', 'SGC', 'TAG', 'Other'];
let sForm = null;                   // what is on the form: { i, name, same, co, grade, cert, paid, pic, check: Set of things to look at }
let sRun = 0, sStream = null, sBorrowed = false, sSeen = null, sWait = null, sIndex = null;

// ---------- reading ----------
function askWorker(c) {
  return new Promise(ok => {
    const job = newId(), buf = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data.buffer;
    sWait = { job, ok }; worker.postMessage({ type: 'slab', job, buf, w: c.width, h: c.height }, [buf]);
  });
}
worker.addEventListener('message', ({ data: m }) => { if (m.type === 'slab' && sWait?.job === m.job) { const { ok } = sWait; sWait = null; ok(m); } });
async function readOnce(c) {
  const r = await askWorker(c); if (r.message) throw new Error(r.message); if (!r.found) return null;
  const pic = document.createElement('canvas'); pic.width = r.w; pic.height = r.h;
  pic.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(new Uint8ClampedArray(r.label), r.w, r.h), 0, 0);
  const o = await Label.read(pic, r.code); return { ...o, card: r.card, same: r.same ?? [], pic };
}
const numOf = i => String(info.cards[i][2]).split('/')[0].toUpperCase().replace(/^[A-Z]+\d*-/, '').replace(/^0+(?=.)/, '');
const labelNum = n => n.replace(/^0+(?=.)/, '');
function settle(r) {                // the number printed on the label decides between look-alike printings
  const all = [...new Set([r.card, ...r.same])].filter(i => i >= 0), nums = r.nums.map(labelNum), fits = i => nums.includes(numOf(i));
  const words = new Set(plain(r.text).split(' ')), name = i => plain(info.cards[i][1]).split(' ')[0];
  if (all.length) { const full = i => r.nums.includes(String(info.cards[i][2]).toUpperCase()), i = all.find(full) ?? (fits(all[0]) ? all[0] : all.find(fits) ?? all[0]); return { i, same: all.filter(k => k !== i), sure: !nums.length || fits(i) || words.has(name(i)) }; }
  // the picture was not recognised: go by the number and name on the label
  const hits = []; if (nums.length) for (let i = 0; i < cardCount; i++) if (fits(i) && words.has(name(i))) { const set = plain(info.sets[info.cards[i][3]]).split(' '); hits.push([i, set.filter(w => words.has(w)).length / set.length]); }
  hits.sort((a, b) => b[1] - a[1]); return { i: hits[0]?.[0] ?? null, same: hits.slice(1, 9).map(h => h[0]), sure: false };
}
function verFrom(i, text) {
  const vs = versions(i).map(v => v[0]), first = /1ST ED/.test(text), rev = /REV/.test(text);
  return vs.find(v => first ? v.startsWith('1st') : rev && v.startsWith('Reverse')) ?? undefined;
}
const top1 = m => [...m].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
const vote = (m, k) => { if (k != null) m.set(k, (m.get(k) || 0) + 1); };
const fresh = () => ({ n: 0, card: new Map(), co: new Map(), grade: new Map(), cert: new Map(), coded: null, last: null, text: '' });
function addRead(s, r) {
  const c = settle(r); s.n++; vote(s.card, c.i); vote(s.co, r.co); vote(s.grade, r.grade);
  if (r.coded) s.coded = r.cert; if (r.coded || r.agree > 1) vote(s.cert, r.cert); else if (r.cert) s.weak = r.cert; s.text += ' ' + r.text; if (c.i != null || !s.last) s.last = { ...r, ...c }; else s.last.pic = r.pic;
}
const gradeNow = s => { const [g, n] = top1(s.grade); return g === '1' && s.grade.has('10') ? ['10', s.grade.get('10')] : [g, n]; };       // "10" sometimes loses its zero
const enough = s => {
  const [g, n] = gradeNow(s), c = top1(s.card)[1], certs = [...s.cert.values()].sort((a, b) => b - a), clear = (certs[0] ?? 0) - (certs[1] ?? 0) >= 2;
  if (!s.card.size && s.n >= 6 && n) return true;          // a card that is not on file: the name gets typed
  return n >= (g === '1' ? 4 : s.coded ? 1 : 2) && c >= (s.coded ? 1 : 2) && (s.coded || clear || (s.n >= 6 && !s.cert.size && !s.weak) || s.n >= 14);
};
function fill(s) {
  const check = new Set(), [i] = top1(s.card), [grade, gn] = gradeNow(s), [cert, cn] = top1(s.cert), [co] = top1(s.co), l = s.last;
  const same = l ? [...new Set([l.i, ...l.same])].filter(k => k != null && k !== i) : [];
  if (i == null || !l?.sure) check.add('card'); if (grade == null || grade === '1' || (!l?.gradeSure && gn < 2)) check.add('grade'); if (!s.coded && cn < 3) check.add('cert'); if (!co) check.add('co');
  sForm = { i, name: i == null ? '' : info.cards[i][1], same, ver: i == null ? undefined : verFrom(i, s.text), co: co ?? null, grade: grade ?? '', cert: s.coded ?? cert ?? s.weak ?? '', paid: null, pic: l?.pic ?? null, check };
  drawSlab(); $('slb').scrollTop = 0;
}

// ---------- camera and photos ----------
const sv = $('svideo'), scan = document.createElement('canvas');
function stopSlab() {
  sRun++; $('scam').hidden = true; sv.srcObject = null; if (sStream && !sBorrowed) sStream.getTracks().forEach(t => t.stop()); sStream = null;
}
$('sscan').onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia) { $('ssay').textContent = 'This browser only allows the camera on a secure (https) link.'; return; }
  const run = ++sRun; sSeen = fresh(); $('ssay').textContent = ''; $('sbegin').hidden = true; $('scam').hidden = false; $('slive').textContent = 'Fit the whole slab in the frame'; $('shand').hidden = false; Label.warm();
  try {
    const s = stream ?? await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } } });
    if (run !== sRun) { if (s !== stream) s.getTracks().forEach(t => t.stop()); return; }
    sStream = s; sBorrowed = s === stream; sv.srcObject = s; await sv.play(); watch(run);
  } catch (e) {
    if (run !== sRun) return; stopSlab(); drawSlab();
    $('ssay').textContent = e.name === 'NotAllowedError' ? 'Camera access is off. Allow it for this page in your browser settings, or use a photo.' : 'The camera did not start. You can use a photo.';
  }
};
async function watch(run) {
  let bad = 0;
  while (run === sRun) {
    if (document.hidden || sv.readyState < 2 || !sv.videoWidth) { await new Promise(r => setTimeout(r, 150)); continue; }
    const vw = sv.videoWidth, vh = sv.videoHeight, k = Math.max(sv.clientWidth / vw, sv.clientHeight / vh), w = sv.clientWidth / k, h = sv.clientHeight / k;      // only the part on screen
    scan.width = Math.round(w); scan.height = Math.round(h); scan.getContext('2d', { willReadFrequently: true }).drawImage(sv, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, scan.width, scan.height);
    let r = null; try { r = await readOnce(scan); bad = 0; } catch (e) { console.error(e); if (++bad > 2) { if (run !== sRun) return; stopSlab(); drawSlab(); $('ssay').textContent = 'The label reader did not load. Check your connection, or type it in.'; return; } }
    if (run !== sRun) return;
    if (r) {
      addRead(sSeen, r); const [i] = top1(sSeen.card), [g] = gradeNow(sSeen), [co] = top1(sSeen.co);
      $('slive').textContent = [i == null ? '' : info.cards[i][1], [co, g].filter(Boolean).join(' ')].filter(Boolean).join(' · ') + (sSeen.cert.size ? '' : ' · hold still, reading the number');
      if (enough(sSeen)) { try { navigator.vibrate?.(60); } catch {} stopSlab(); return fill(sSeen); }
    }
    await new Promise(r => setTimeout(r, 40));
  }
}
$('shand').onclick = () => { const s = sSeen; stopSlab(); fill(s ?? fresh()); };
for (const id of ['sshot', 'spick']) $(id).onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; const run = ++sRun; $('ssay').textContent = 'Reading the label…';
  try {
    const im = await createImageBitmap(f), k = Math.min(2, 2600 / Math.max(im.width, im.height)), c = document.createElement('canvas');
    c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d', { willReadFrequently: true }).drawImage(im, 0, 0, c.width, c.height); im.close?.();
    const r = await readOnce(c); if (run !== sRun) return;
    if (!r) { $('ssay').textContent = 'I couldn’t find a slab in that photo. Fill the picture with one slab, or type it in.'; return; }
    const s = fresh(); addRead(s, r);
    if (!r.cert) {                  // number missed: one more look at a slightly different size
      const d = document.createElement('canvas'); d.width = Math.round(c.width * 0.86); d.height = Math.round(c.height * 0.86); d.getContext('2d', { willReadFrequently: true }).drawImage(c, 0, 0, d.width, d.height);
      const r2 = await readOnce(d); if (run !== sRun) return; if (r2) addRead(s, r2);
    }
    fill(s);
  } catch (err) { console.error(err); if (run === sRun) $('ssay').textContent = 'That photo could not be read. Try again, or type it in.'; }
};
$('stype').onclick = () => { sForm = { i: null, name: '', same: [], co: null, grade: '', cert: '', paid: null, pic: null, check: new Set() }; drawSlab(); $('sname2').focus(); };

// ---------- form ----------
const plainCert = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sameSlab = (a, co, cert) => !!cert && a.slab?.cert === cert && a.slab.co === co;
function findCards(text) {
  const need = plain(text).split(' ').filter(Boolean); if (!need.length) return [];
  sIndex ??= info.cards.slice(0, cardCount).map((c, i) => ` ${plain(c[1])} ${plain(info.sets[c[3]])} ${plain(String(c[2]))} ${numOf(i).toLowerCase()} ${isJp(i) ? 'japanese' : 'english'} `);
  const out = []; for (let i = 0; i < sIndex.length; i++) if (need.every(w => sIndex[i].includes(' ' + w))) out.push([i, sIndex[i].length - (plain(info.cards[i][1]).startsWith(need[0]) ? 40 : 0)]);
  return out.sort((a, b) => a[1] - b[1]).map(x => x[0]);
}
const cardLine = i => [isOp(i) ? 'One Piece' : isJp(i) ? 'Japanese' : 'English', info.sets[info.cards[i][3]], info.cards[i][2]].filter(Boolean).join(' · ');
function pickCard(i) { sForm.same = [...new Set([sForm.i, ...sForm.same])].filter(k => k != null && k !== i); sForm.i = i; sForm.picked = true; sForm.name = info.cards[i][1]; sForm.ver = undefined; sForm.check.delete('card'); $('sname2').value = ''; $('sother').hidden = true; drawSlab(); }
function drawPicks() {
  const box = $('spicks'), text = $('sname2').value, list = text.trim() ? findCards(text) : sForm.same; box.replaceChildren();
  for (const i of list.slice(0, 20)) { const b = el('button', 'alt'); b.append(el('span', '', `${info.cards[i][1]}, ${cardLine(i)}`)); b.onclick = () => pickCard(i); box.append(b); }
  if (text.trim()) {
    const b = el('button', 'text', `Not listed? Use “${text.trim()}” as the name`); b.onclick = () => { sForm.i = null; sForm.name = text.trim(); sForm.check.delete('card'); $('sname2').value = ''; $('sother').hidden = true; drawSlab(); }; box.append(b);
  }
}
function drawSlab() {
  $('scoll').textContent = `Collection (${size()})`; $('sbegin').hidden = !!sForm || !$('scam').hidden; $('sform').hidden = !sForm; if (!sForm) return;
  const f = sForm, pic = $('slabel'); pic.hidden = !f.pic; if (f.pic) { pic.width = f.pic.width; pic.height = f.pic.height; pic.getContext('2d').drawImage(f.pic, 0, 0); }
  const im = $('scardpic'), known = f.i != null; im.hidden = !known; if (known) { const src = `https://tcgplayer-cdn.tcgplayer.com/product/${info.cards[f.i][0]}_200w.jpg`; if (im.src !== src) im.src = src; }
  $('sthis').hidden = !f.name; $('scardname').textContent = f.name; $('scardsub').textContent = known ? cardLine(f.i) : '';
  if (!f.name) $('sother').hidden = false;
  $('swrong').textContent = $('sother').hidden ? 'Wrong card?' : 'Keep this card'; $('swrong').hidden = !f.name;
  const box = $('scos'); box.replaceChildren();
  for (const c of COS) { const b = el('button', 'cond', c); b.style.setProperty('--c', '#fff'); b.style.setProperty('--f', '#101114'); b.setAttribute('aria-pressed', c === f.co); b.onclick = () => { f.co = c; f.check.delete('co'); drawSlab(); }; box.append(b); }
  for (const [id, v] of [['sgrade', f.grade], ['scert', f.cert], ['spaid', f.paid == null ? '' : null]]) if (v != null && document.activeElement !== $(id)) $(id).value = v;
  drawPicks(); checkSlab();
}
function checkSlab() {
  const f = sForm, look = k => f.check.has(k), dup = coll.find(e => sameSlab(e, f.co, f.cert));
  const twins = f.i != null && f.same.some(k => info.cards[k][2] === info.cards[f.i][2] && isJp(k) === isJp(f.i));          // same number, same picture: only the person can tell
  $('scardhint').textContent = look('card') ? 'I\u2019m not sure about this card. Check it.' : 'Another printing looks the same. Tap Wrong card? to compare.';
  $('scardhint').hidden = !f.name || !(look('card') || (twins && !f.picked)); $('sgrade').classList.toggle('look', look('grade') || !f.grade); $('scert').classList.toggle('look', look('cert') || !f.cert); $('scowarn').hidden = !!f.co;
  $('scerthint').textContent = !f.cert ? 'No cert number read. Some cases only have it on the back. You can type it.' : look('cert') ? 'Check this number against the label.' : '';
  $('sdup').hidden = !dup; const miss = !f.name ? 'Pick the card first.' : !f.co ? 'Pick the grading company.' : !f.grade ? 'Type the grade.' : f.paid == null ? 'Type what you paid to add it.' : '';
  $('sadd').disabled = !!miss || !!dup; $('smiss').textContent = dup ? '' : miss;
  $('sadd').textContent = 'Add to collection' + (f.paid == null ? '' : ' · ' + money(f.paid));
}
$('swrong').onclick = () => { $('sother').hidden = !$('sother').hidden; drawSlab(); if (!$('sother').hidden && !sForm.same.length) $('sname2').focus(); };
$('sname2').oninput = drawPicks;
$('sgrade').oninput = () => { sForm.grade = $('sgrade').value.trim().replace(',', '.').slice(0, 20); sForm.check.delete('grade'); checkSlab(); };
$('scert').oninput = () => { sForm.cert = plainCert($('scert').value).slice(0, 20); sForm.check.delete('cert'); checkSlab(); };
$('spaid').oninput = () => { sForm.paid = num($('spaid').value); checkSlab(); };
for (const id of ['sname2', 'sgrade', 'scert', 'spaid']) $(id).onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
$('sadd').onclick = () => {
  checkSlab(); if ($('sadd').disabled) return; const f = sForm, c = f.i == null ? null : info.cards[f.i];
  const e = { uid: newId(), id: c ? c[0] : 0, cond: 'NM', slab: { co: f.co, grade: f.grade, cert: f.cert }, ver: f.ver, wl: false, jp: c ? isJp(f.i) : false, name: f.name, set: c ? info.sets[c[3]] : '', num: c ? c[2] : '', paid: cents(f.paid) };
  coll.push(e); if (!save()) { coll = coll.filter(x => x !== e); return; } try { navigator.storage?.persist?.(); } catch {}
  sForm = null; $('spaid').value = ''; $('sother').hidden = true; drawSlab(); $('slb').scrollTop = 0; $('ssay').textContent = '';
  toast(`Added ${slabName(e)} ${e.name}`, () => { coll = coll.filter(x => x.uid !== e.uid); save(); drawSlab(); });
};
$('scancel').onclick = () => { sForm = null; $('spaid').value = $('sname2').value = ''; $('sother').hidden = true; $('ssay').textContent = ''; drawSlab(); };
$('sdupsell').onclick = () => { const e = coll.find(x => sameSlab(x, sForm.co, sForm.cert)); if (e && sell([e])) { closeSlab(); openCollection('sold'); } };

// ---------- a slab in the collection ----------
const CERTLINK = { PSA: c => `https://www.psacard.com/cert/${c}`, CGC: c => `https://www.cgccards.com/certlookup/${c}/` };
function slabDrawer(e) {
  const d = el('div', 'drawer'), s = e.slab, line = el('div', 'line'), line2 = el('div', 'line');
  const [w, i] = dollars('Your price', e.own?.NM), [g, gi] = field('Grade', '10', s.grade), [c, ci] = field('Cert number', 'none', s.cert);
  gi.inputMode = 'text';
  i.onchange = () => { const n = num(i.value); if (n == null) delete e.own; else e.own = { NM: n }; save(); setTimeout(redraw, 200); };
  gi.onchange = () => { const v = gi.value.trim().replace(',', '.').slice(0, 20); if (v) s.grade = v; save(); setTimeout(redraw, 200); };
  ci.onchange = () => { s.cert = plainCert(ci.value).slice(0, 20); save(); setTimeout(redraw, 200); };
  line.append(w, g); line2.append(c); d.append(line, line2);
  if (s.cert && CERTLINK[s.co]) { const a = el('a', '', `Look it up on ${s.co}’s site`); a.href = CERTLINK[s.co](encodeURIComponent(s.cert)); a.target = '_blank'; a.rel = 'noopener'; d.append(a); }
  return d;
}

// ---------- open and close ----------
function openSlab() { $('toast').hidden = true; sForm = null; $('spaid').value = $('sname2').value = ''; $('sother').hidden = true; $('ssay').textContent = ''; $('slb').hidden = false; $('slb').scrollTop = 0; drawSlab(); Label.warm(); }
function closeSlab() { stopSlab(); sForm = null; $('slb').hidden = $('toast').hidden = true; startLabels(); if (!$('coll').hidden) drawCollection(null); }
$('slabs').onclick = $('cslab').onclick = openSlab; $('sback').onclick = closeSlab;
$('scoll').onclick = () => { closeSlab(); openCollection('coll'); };
document.addEventListener('visibilitychange', () => { if (document.hidden && !$('scam').hidden) { stopSlab(); drawSlab(); } });
