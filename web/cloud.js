// Login and automatic saving. The lists always live on the device first, so everything works without internet;
// when someone is logged in, a copy goes to their own private place in the cloud (Firebase: Auth + Firestore, plain web requests).
// When two devices changed things, the changes are put together card by card instead of one copy replacing the other.
const CLOUD = { key: 'AIzaSyDgw3sDo3ZgiWQb9hxQ_22QP8ltZGsCkJ4', project: 'binder-scanner-f51e3' };      // not secrets: the database rules decide who can read what
const LKEY = 'cloud-v1';                     // { email, uid, refresh, seen: version of the cloud copy, marks: { card uid: fingerprint }, dirty, at }
let me = read(LKEY, null), pass = null, passEnds = 0, syncing = null, later = 0, quiet = false, trouble2 = '', changes = 0;
const keepMe = () => { quiet = true; write(LKEY, me); quiet = false; };

// ---------- requests ----------
class CloudError extends Error { constructor(code, status) { super(code); this.code = code; this.status = status; } }
async function ask(url, body, auth) {
  let r; const stop = new AbortController(), t = setTimeout(() => stop.abort(), 30000);
  try {
    r = await fetch(url, { method: body ? 'POST' : 'GET', signal: stop.signal, cache: 'no-store', referrerPolicy: 'strict-origin-when-cross-origin', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth ? { Authorization: 'Bearer ' + auth } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => null); if (r.ok) return j;
    const e = Array.isArray(j) ? j[0]?.error : j?.error; throw new CloudError(String(e?.status && url.includes('firestore') ? e.status : e?.message ?? e ?? 'HTTP').split(' ')[0], r.status);
  } catch (e) { throw e instanceof CloudError ? e : new CloudError('OFFLINE', 0); } finally { clearTimeout(t); }
}
const account = (what, body) => ask(`https://identitytoolkit.googleapis.com/v1/accounts:${what}?key=${CLOUD.key}`, body);
const DOCS = () => `projects/${CLOUD.project}/databases/(default)/documents`, HOST = 'https://firestore.googleapis.com/v1/';
async function ticket() {                    // logins last an hour; this renews them without asking
  if (pass && Date.now() < passEnds) return pass;
  const j = await ask(`https://securetoken.googleapis.com/v1/token?key=${CLOUD.key}`, { grant_type: 'refresh_token', refresh_token: me.refresh });
  if (me) { me.refresh = j.refresh_token; keepMe(); } pass = j.id_token; passEnds = Date.now() + (j.expires_in - 120) * 1000; return pass;
}

// ---------- the copy in the cloud: one text, cut in parts because one record holds 1 MB at most ----------
const PART = 900000, text = v => ({ stringValue: v }), whole = v => ({ integerValue: String(v) });
async function fetchCopy() {                 // -> { seen, data } or null when there is none yet
  const auth = await ticket(), main = `${DOCS()}/users/${me.uid}`;
  for (let i = 0; i < 4; i++) {
    let d; try { d = await ask(HOST + main, null, auth); } catch (e) { if (e.status === 404) return null; throw e; }
    const n = +d.fields.parts.integerValue, rev = d.fields.rev.stringValue; let all = d.fields.text.stringValue;
    if (n > 1) {
      const got = await ask(`${HOST}${DOCS()}:batchGet`, { documents: Array.from({ length: n - 1 }, (_, k) => `${main}/parts/${k + 1}`) }, auth), by = new Map(got.filter(g => g.found).map(g => [g.found.name.split('/').pop(), g.found.fields]));
      const parts = Array.from({ length: n - 1 }, (_, k) => by.get(String(k + 1))); if (parts.some(p => p?.rev.stringValue !== rev)) continue;       // saved by another device in between: look again
      all += parts.map(p => p.text.stringValue).join('');
    }
    return { seen: d.updateTime, data: JSON.parse(all) };
  }
  throw new CloudError('BUSY', 409);
}
async function putCopy(data, seen) {         // refuses when the copy changed since `seen`
  const auth = await ticket(), main = `${DOCS()}/users/${me.uid}`, rev = newId();
  const all = JSON.stringify(data).replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')), n = Math.ceil(all.length / PART);
  const writes = [{ update: { name: main, fields: { text: text(all.slice(0, PART)), parts: whole(n), rev: text(rev) } }, currentDocument: seen ? { updateTime: seen } : { exists: false } }];
  for (let k = 1; k < n; k++) writes.push({ update: { name: `${main}/parts/${k}`, fields: { text: text(all.slice(k * PART, (k + 1) * PART)), rev: text(rev) } } });
  const r = await ask(`${HOST}${DOCS()}:commit`, { writes }, auth); return r.writeResults[0].updateTime ?? r.commitTime;
}

// ---------- putting two copies together ----------
const LISTS = ['coll', 'sold', 'scans'];
const steady = v => Array.isArray(v) ? '[' + v.map(steady) + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => k + ':' + steady(v[k])) + '}' : JSON.stringify(v) ?? 'null';
const mark = (list, e) => { const s = list + steady(e); let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a, 33) ^ c; b = Math.imul(b, 31) + c | 0; } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
function tidy(d) {                           // the same check a backup file gets
  const used = new Set(); return { coll: cleanCards(d?.coll, false, used), sold: cleanCards(d?.sold, true, used), scans: cleanCards(d?.scans, false, used), prices: cleanPrices(d?.prices), codes: Object.fromEntries(Object.entries(d?.codes ?? {}).filter(([k, v]) => /^\d{13}$/.test(k) && Number.isInteger(v))), pct: typeof d?.pct === 'string' ? d.pct : '' };
}
const mine = () => tidy(JSON.parse(JSON.stringify({ coll, sold, scans: cart, prices: condPrices, codes, pct: read('pct', '') })));
const marksOf = d => Object.fromEntries(LISTS.flatMap(l => d[l].map(e => [e.uid, mark(l, e)])));
function combine(here, there, base) {        // base: fingerprints from the last time both were the same
  const place = d => new Map(LISTS.flatMap(l => d[l].map(e => [e.uid, { l, e, m: mark(l, e) }]))), A = place(here), B = place(there), out = { coll: [], sold: [], scans: [] };
  const pick = id => {
    const a = A.get(id), b = B.get(id), was = base[id];
    if (a && b) return a.m === was ? b : a;                       // only changed there: theirs. Changed here: ours.
    if (a) return a.m === was ? null : a;                         // removed there, unless it was new or changed here
    return b.m === was ? null : b;                                // removed here, unless it was new or changed there
  };
  for (const id of new Set([...A.keys(), ...B.keys()])) { const p = pick(id); if (p) out[p.l].push(p.e); }
  out.prices = { ...there.prices }; for (const [k, v] of Object.entries(here.prices)) if (!(out.prices[k]?.at > v.at)) out.prices[k] = v;
  out.codes = { ...there.codes, ...here.codes }; out.pct = here.pct || there.pct; return out;
}
function putHere(d) {
  const was = { coll, sold, cart, condPrices, codes }; quiet = true;
  ({ coll, sold } = d); cart = d.scans; condPrices = d.prices; codes = d.codes;
  const ok = write(KEY, coll) && write(CARTKEY, cart) && write(SKEY, sold) && write(CKEY, condPrices) && write(CODEKEY, codes) && write('pct', d.pct);
  if (!ok) { ({ coll, sold, cart, condPrices, codes } = was); write(KEY, coll); write(CARTKEY, cart); write(SKEY, sold); write(CKEY, condPrices); write(CODEKEY, codes); quiet = false; throw new CloudError('FULL', 0); }
  quiet = false; $('pct').value = d.pct; $('toast').hidden = true; pageAdds.clear();
  if (!$('coll').hidden) drawCollection(null); else if (mode !== 'start') summary(); startLabels(); if (!$('seal').hidden) drawSealed(); if (!$('slb').hidden && !sForm) drawSlab();
}
// not while something is being typed or priced: those boxes belong to the cards on screen
const handsOn = () => !$('pay').hidden || !$('exp').hidden || !$('coll').hidden && !$('bask').hidden || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '') && !$('clp').contains(document.activeElement);

// ---------- keeping both the same ----------
function sync(now) {
  clearTimeout(later); if (!me || !info || !ready) return Promise.resolve();
  if (!now) { later = setTimeout(sync, 1500, true); return Promise.resolve(); }
  return syncing ??= run().finally(() => { syncing = null; drawCloud(); if (me?.dirty && !trouble2) sync(); });
}
async function run() {
  const who = me.uid; trouble2 = ''; drawCloud();
  try {
    for (let i = 0; i < 5; i++) {
      const there = await fetchCopy(); if (me?.uid !== who) return;
      if (there && there.seen !== me.seen) {
        if (handsOn()) { trouble2 = 'WAIT'; later = setTimeout(sync, 3000, true); return; }
        const theirs = tidy(there.data), ours = mine(), both = combine(ours, theirs, me.marks ?? {});
        putHere(both); me.seen = there.seen; me.marks = marksOf(theirs); me.dirty = steady(both) !== steady(theirs); keepMe();
      }
      if (there && !me.dirty) { me.at = Date.now(); keepMe(); return; }
      const data = mine(), n = changes;
      try {
        const seen = await putCopy(data, there?.seen); if (me?.uid !== who) return;
        me.seen = seen; me.marks = marksOf(data); me.dirty = changes !== n; me.at = Date.now(); keepMe(); return;
      } catch (e) { if (!['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'ABORTED', 'NOT_FOUND'].includes(e.code)) throw e; }      // another device was faster: take its changes in first
    }
    throw new CloudError('BUSY', 409);
  } catch (e) {
    trouble2 = e.code ?? 'ERROR'; console.error('cloud', trouble2, e.code ? '' : e);
    if (me && !/TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN|FULL|PERMISSION_DENIED/.test(trouble2)) later = setTimeout(sync, 30000, true);
  }
}
const SAVED = () => [KEY, CARTKEY, SKEY, CKEY, CODEKEY, 'pct'];
function changed(k) { if (quiet || !me || !SAVED().includes(k)) return; changes++; if (!me.dirty) { me.dirty = true; keepMe(); } sync(); drawCloud(); }
function startCloud() { drawCloud(); if (me) sync(true); }
addEventListener('online', () => sync(true));
document.addEventListener('visibilitychange', () => { if (!me) return; if (document.hidden) { if (me.dirty) sync(true); } else sync(true); });
addEventListener('storage', e => { if (e.key !== LKEY) return; const before = me?.uid; me = read(LKEY, null); if (me?.uid !== before) { pass = null; if (me) sync(true); } drawCloud(); });

// ---------- page ----------
const SAY = {
  OFFLINE: 'No internet right now. Your changes are saved on this device and go to the cloud when you’re back online.', WAIT: 'Waiting for you to finish typing.', BUSY: 'The cloud is busy. Trying again in a moment.', FULL: 'This device’s storage is full, so the cloud copy could not be loaded.',
  EMAIL_EXISTS: 'That email already has a login. Tap Log in.', INVALID_LOGIN_CREDENTIALS: 'Wrong email or password.', INVALID_PASSWORD: 'Wrong email or password.', EMAIL_NOT_FOUND: 'Wrong email or password.', INVALID_EMAIL: 'That doesn’t look like an email address.', MISSING_PASSWORD: 'Type your password.',
  WEAK_PASSWORD: 'Use a longer password.', PASSWORD_DOES_NOT_MEET_REQUIREMENTS: 'Use a longer password.', TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many tries. Wait a few minutes, then try again.', OPERATION_NOT_ALLOWED: 'New logins are turned off for this app.', ADMIN_ONLY_OPERATION: 'New logins are turned off for this app.',
  PERMISSION_DENIED: 'This login can’t save here.', TOKEN_EXPIRED: 'Log out and log in again to keep saving.', USER_DISABLED: 'This login is turned off.', USER_NOT_FOUND: 'This login no longer exists.', INVALID_REFRESH_TOKEN: 'Log out and log in again to keep saving.', RESOURCE_EXHAUSTED: 'The free daily limit is used up. Saving goes on tomorrow.'
};
const say = c => SAY[c] ?? 'Something went wrong. Try again.';
const clock = t => { const d = new Date(t), time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + time; };
function cloudLine() {
  if (!me) return ''; if (trouble2) return trouble2 === 'WAIT' ? 'Saving in a moment…' : say(trouble2);
  return syncing || me.dirty ? 'Saving…' : me.at ? `Saved to the cloud ${clock(me.at)}` : 'Connecting…';
}
function drawCloud() {
  const on = !!CLOUD.key; $('cloud').hidden = !on; if (!on) return;
  $('cloud').textContent = !me ? 'Log in to save automatically' : trouble2 && trouble2 !== 'WAIT' ? 'Not saved to the cloud yet' : syncing || me.dirty ? 'Saving…' : 'Saved to the cloud ✓';
  $('clout').hidden = !!me; $('clin').hidden = !me; $('clask').hidden = true; $('clstat').textContent = cloudLine(); $('clmail').textContent = me?.email ?? ''; if (!$('coll').hidden) drawBackup();
}
function openCloud() { $('clsay').textContent = ''; $('clp').hidden = false; drawCloud(); }
$('cloud').onclick = openCloud; $('clback').onclick = () => { $('clpw').value = ''; $('clp').hidden = true; };
async function enter(what) {
  const email = $('clem').value.trim(), password = $('clpw').value, btns = ['cllog', 'clnew', 'clforgot'];
  if (!email) { $('clsay').textContent = 'Type your email.'; return $('clem').focus(); }
  if (what !== 'sendOobCode' && !password) { $('clsay').textContent = 'Type your password.'; return $('clpw').focus(); }
  if (what === 'signUp' && password.length < 8) { $('clsay').textContent = 'Use at least 8 characters for a new password.'; return $('clpw').focus(); }
  btns.forEach(b => { $(b).disabled = true; }); $('clsay').textContent = 'One moment…';
  try {
    if (what === 'sendOobCode') { await account(what, { requestType: 'PASSWORD_RESET', email }); $('clsay').textContent = 'If that email has a login, a link to set a new password is on its way. Check spam too.'; return; }
    const j = await account(what, { email, password, returnSecureToken: true });
    pass = j.idToken; passEnds = Date.now() + (j.expiresIn - 120) * 1000; me = { email: j.email ?? email, uid: j.localId, refresh: j.refreshToken, marks: {}, dirty: true }; keepMe();
    $('clpw').value = ''; $('clsay').textContent = ''; document.activeElement?.blur(); await sync(true);
  } catch (e) { $('clsay').textContent = e.code === 'OFFLINE' ? 'No internet. Try again when you’re online.' : say(e.code); }
  finally { btns.forEach(b => { $(b).disabled = false; }); drawCloud(); }
}
$('clform').onsubmit = e => { e.preventDefault(); enter('signInWithPassword'); };
$('clnew').onclick = () => enter('signUp'); $('clforgot').onclick = () => enter('sendOobCode');
$('clsync').onclick = () => sync(true);
$('clleave').onclick = async () => {
  await sync(true); const unsaved = me?.dirty || trouble2;
  $('clasktext').textContent = unsaved ? 'Your last changes are not in the cloud yet. If you log out now, they are lost.' : 'Your cards stay in the cloud and come back when you log in again. They are removed from this device.';
  $('clask').hidden = false; $('clyes').textContent = unsaved ? 'Log out anyway' : 'Log out';
};
$('clno').onclick = () => { $('clask').hidden = true; };
$('clyes').onclick = () => {
  clearTimeout(later); me = null; pass = null; trouble2 = ''; quiet = true; localStorage.removeItem(LKEY); quiet = false;
  putHere({ coll: [], sold: [], scans: [], prices: {}, codes: {}, pct: '' }); drawCloud();
};
drawCloud();
