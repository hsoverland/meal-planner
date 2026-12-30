'use strict';
const SLOTS = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['snack', 'Snack'], ['dinner', 'Dinner'], ['sweet', 'Sweet'], ['extra', 'Extras']];
const AISLES = ['Produce', 'Dairy, eggs and tofu', 'Frozen', 'Pantry', 'Bakery', 'Other', 'Staples'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TABS = ['today', 'week', 'groceries', 'recipes'];
const $ = q => document.querySelector(q);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) && n >= 0 ? n : null; };
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode or full */ } }
};

/* ---------- dates ---------- */
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (key, n) => { const [y, m, d] = key.split('-').map(Number); return iso(new Date(y, m - 1, d + n)); };
const monday = () => { const d = new Date(); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return iso(d); };
const nice = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };

/* ---------- state and saving ---------- */
let seed, S = null, ME = null, gid = store.get('mp-group', ''), week = monday(), viewer = '';
let tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'today';
let day = null;   // the open day, 0 to 6. null follows today's date
const openDay = () => day ?? (week === monday() ? (new Date().getDay() + 6) % 7 : 0);
let find = '', kind = '', draft = null, queue = [], installEvent = null, flushing = false, groupMark = null;
let dirty = store.get('mp-dirty2', {});   // changes that haven't reached the server yet, by group

class ApiError extends Error { constructor(code, text) { super(text); this.code = code; } }
async function api(method, path, body) {
  let r;
  try { r = await fetch(path, method === 'GET' ? {} : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); }
  catch { throw new ApiError(0, 'Couldn’t reach your server.'); }
  const o = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, r.status >= 502 ? 'Couldn’t reach your server.' : o.error || 'Something went wrong.');
  return o;
}
const group = () => ME.groups.find(g => g.id === gid) || ME.groups[0];
const members = () => group().members;
function setMe(o) {
  ME = { user: o.user, groups: o.groups, users: o.users };
  gid = group().id;
  store.set('mp-group', gid);
  if (!members().some(m => m.id === viewer)) viewer = ME.user.id;
}
function put(path, value) {
  if (path[0] !== 'weeks') { if (value === null) delete S[path[0]][path[1]]; else S[path[0]][path[1]] = value; return; }
  const box = ((S.weeks[path[1]] ||= {})[path[2]] ||= {});
  if (value === null) delete box[path[3]]; else box[path[3]] = value;
}
async function loadGroup() {
  S = await api('GET', `/api/g/${gid}/state`);
  groupMark = S.group; delete S.group;
  Object.values(dirty[gid] || {}).forEach(([p, v]) => put(p, v));
  // Keep a copy for offline use, including on the very first visit.
  if (window.caches) try { const c = await caches.open('meals-v3'); await c.addAll(['/api/me', `/api/g/${gid}/state`]); } catch { /* not vital */ }
}
// Every change is one small piece, so two people can edit the same week at once.
function change(...list) {
  const box = dirty[gid] ||= {};
  for (const [path, value] of list) { put(path, value); box[path.join('/')] = [path, value]; }
  store.set('mp-dirty2', dirty);
  flush();
}
async function flush() {
  if (flushing || !ME) return;
  flushing = true;
  let msg = '';
  try {
    for (const g of Object.keys(dirty)) while (Object.keys(dirty[g] || {}).length) {
      const sent = Object.entries(dirty[g]).slice(0, 2000), marks = sent.map(([, c]) => JSON.stringify(c));
      let r;
      try { r = await api('PATCH', '/api/g/' + g, { changes: sent.map(([, c]) => c) }); }
      catch (e) { if (e.code !== 404) throw e; toast('You’re no longer in that group, so its last changes weren’t saved.'); }
      sent.forEach(([k, c], i) => { if (JSON.stringify(dirty[g][k]) === marks[i]) delete dirty[g][k]; });
      store.set('mp-dirty2', dirty);
      if (r && g === gid && S && r.rev === S.rev + 1) S.rev = r.rev;
    }
  } catch (e) {
    if (e.code === 401) signedOut();
    else msg = e.code >= 500 && e.code < 502 ? e.message : 'Offline. Your changes are saved on this device and will sync later.';
  }
  $('#status').textContent = msg;
  flushing = false;
}
const waiting = () => Object.values(dirty).some(d => Object.keys(d).length);
const typing = () => $('#dlg').open || document.activeElement?.matches('#find,#kind');
// Redraws after someone else's change without losing what's being typed in the add box.
function redraw() {
  const old = $('form[data-f=custom] input'), value = old?.value, focus = old && old === document.activeElement;
  render();
  const now = $('form[data-f=custom] input');
  if (now && value) now.value = value;
  if (now && focus) now.focus({ preventScroll: true });
}
async function refresh() {
  if (!ME || !S) return;
  await flush();
  if (!ME || waiting()) return;
  try {
    const g = gid, r = await api('GET', `/api/g/${g}/rev`), moved = r.group !== groupMark;
    if (r.app) newer(r.app);
    if (g !== gid || waiting() || typing()) return;
    if (moved) setMe(await api('GET', '/api/me'));
    if (moved || r.rev !== S.rev) { await loadGroup(); redraw(); }
  } catch (e) {
    if (e.code === 401) signedOut();
    else if (e.code === 404) { setMe(await api('GET', '/api/me')); await loadGroup(); render(); }
  }
}
/* ---------- app updates ---------- */
const VERSION = document.documentElement.dataset.version;
// The server was updated while this page was open.
function newer(v) {
  if (!VERSION || v === VERSION || $('#newer').innerHTML) return;
  $('#newer').innerHTML = '<span>The app was updated.</span><button data-a="reload">Reload</button>';
}
const pushable = () => isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const subscription = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();
async function subscribe() {
  const reg = await navigator.serviceWorker.ready, { key } = await api('GET', '/api/push');
  const options = { userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) };
  let sub;
  try { sub = await reg.pushManager.subscribe(options); }
  catch (e) {   // signed up with an older key
    const old = e.name === 'InvalidStateError' && await reg.pushManager.getSubscription();
    if (!old) throw e;
    await old.unsubscribe();
    sub = await reg.pushManager.subscribe(options);
  }
  await api('POST', '/api/push', sub.toJSON());
  store.set('mp-push', true);
}
async function unsubscribe() {
  store.set('mp-push', false);
  const sub = pushable() && await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (!sub) return;
  await api('DELETE', '/api/push', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}
// Phones replace these addresses now and then, so send the current one each time the app opens.
const keepPush = () => { if (pushable() && store.get('mp-push', false) && Notification.permission === 'granted') subscribe().catch(() => {}); };
async function drawPush() {
  const box = $('#push');
  if (!box) return;
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  if (!isSecureContext) box.textContent = 'Open the app through its https address to get notifications.';
  else if (!pushable()) box.textContent = ios && !installed() ? 'On iPhone, add the app to your Home Screen first, then turn this on from there.' : 'This browser can’t show notifications.';
  else if (Notification.permission === 'denied') box.textContent = 'Notifications are blocked for this app. Allow them in your phone or browser settings first.';
  else {
    const on = store.get('mp-push', false) && Notification.permission === 'granted' && !!await subscription();
    box.innerHTML = on ? '<p>On for this device. You’ll hear when the app is updated.</p><div class="acts"><button data-a="pushtest">Send a test</button><button data-a="pushoff">Turn off</button></div>'
      : '<p>Get a notification when the app is updated.</p><div class="acts"><button class="main" data-a="pushon">Turn on</button></div>';
  }
}
const askPush = () => ME && installed() && pushable() && Notification.permission === 'default' && !store.get('mp-noask', false)
  ? '<div class="note thaw ask"><p>Want a notification when the app is updated?</p><div class="acts"><button data-a="pushon">Turn on</button><button data-a="pushno">No thanks</button></div></div>' : '';
const UPDATE = 'midclt call -j app.pull_images meal-planner';
async function updatesDialog() {
  let v;
  try { v = await api('GET', '/api/version'); } catch (e) { return toast(e.message); }
  const list = l => `<ul>${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
  open('Updates', (v.ready ? `<h3>Version ${esc(v.ready.version)} is ready to install</h3>${list(v.ready.notes)}
    <p>If you set up automatic updates, it installs by itself. To install it now, run this in the TrueNAS shell:</p><pre>sudo ${UPDATE}</pre><div class="acts"><button class="main" data-a="copycmd">Copy</button></div>` : '')
    + `<h3>You have version ${esc(v.version)}</h3>${list(v.notes)}${!v.ready && ME.user.admin ? '<p class="hint">You have the newest version.</p>' : ''}`);
}
function go(hash) { if (hash === '#updates' && ME) { history.replaceState(null, '', '#' + tab); updatesDialog(); } }

async function switchGroup(id) {
  await flush();
  const old = gid;
  gid = id;
  try { await loadGroup(); } catch (e) { gid = old; await loadGroup().catch(() => {}); return toast(e.message); }
  setMe(ME); render(); close();
}

/* ---------- lookups ---------- */
const items = () => ({ ...seed.items, ...S.items });
const COOKED = 2.8;   // grams of cooked rice from a gram of dry
// Older recipes counted cooked rice. The list now buys it dry.
const dryRice = l => l?.map(b => b[0] === 'rice' ? ['dryrice', Math.round(b[1] / COOKED)] : b);
function recipes() {
  const all = {};
  for (const r of seed.recipes) all[r.id] = r;
  for (const [k, r] of Object.entries(S.recipes)) all[k] = r.batch ? { ...r, batch: dryRice(r.batch), per: dryRice(r.per) } : r;
  for (const k in all) if (all[k].hidden) delete all[k];
  return all;
}
// Meals already on a calendar keep working even if their recipe was removed from the list.
const recipe = id => recipes()[id] || seed.recipes.find(r => r.id === id) || null;
const ref = (part, id, key = week) => ['weeks', key, part, id];
function plan(key = week) {
  const w = S.weeks[key] || {};
  const meals = Object.entries(w.meals || {}).map(([id, m]) => ({ ...m, id })).filter(m => m.d >= 0 && m.d < 7 && SLOTS.some(s => s[0] === m.s));
  meals.sort((a, b) => a.d - b.d || SLOTS.findIndex(s => s[0] === a.s) - SLOTS.findIndex(s => s[0] === b.s) || (a.o || 0) - (b.o || 0));
  return { key, meals, have: w.have || {}, bought: w.bought || {}, custom: Object.entries(w.custom || {}).map(([id, c]) => ({ ...c, id })) };
}
const bare = m => { const { id, ...rest } = m; return rest; };   // eslint-disable-line no-unused-vars
const target = k => ME.user.targets[k] || { cal: 2000, protein: 150, sodium: 2300 }[k];

/* ---------- who eats what ---------- */
const eaters = m => m.who ? members().filter(x => m.who.includes(x.id)) : members();
const sizeOf = (m, person) => num(m.size?.[person.id]) || person.size || 1;
const portions = m => eaters(m).reduce((t, x) => t + sizeOf(m, x), 0) + (m.plus || 0);
const nameOf = id => members().find(x => x.id === id)?.name || 'someone';
const whoList = ids => ids.length === members().length ? undefined : ids;

/* ---------- grocery maths ---------- */
const mix = n => { const w = Math.floor(n + .02), f = n - w, hit = [[.25, '¼'], [1 / 3, '⅓'], [.5, '½'], [2 / 3, '⅔'], [.75, '¾']].find(x => Math.abs(x[0] - f) < .06); return f < .06 ? String(w) : hit ? (w || '') + hit[1] : String(Math.round(n * 10) / 10); };
// ---------- what carries over ----------
// Weeks a leftover is counted for: once opened, and unopened. These are rough, so short-lived things also get a reminder to check them.
const LIFE = { Produce: [1, 1], 'Dairy, eggs and tofu': [1, 3], Bakery: [1, 1] };
const LIVES = Object.fromEntries([
  [[3, 3], 'egg onion garlic ginger lemon lime apple orange carrot babycar tortilla corntort muffin'], [[2, 2], 'celery'], [[2, 6], 'cheddar string creamch mozz'],
  [[1, 4], 'tofu baked almondmilk feta'], [[1, 99], 'bbeans chickpeas tomatoes puree tomsauce marinara salsa lsoup broth pineapple'], [[4, 99], 'pickles chipotle']
].flatMap(([v, ks]) => ks.split(' ').map(k => [k, v])));
const life = (k, it) => LIVES[k] || LIFE[it.aisle] || [99, 99];
const weeksApart = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 6048e5);
// Drops what has probably gone off by the given week. Opened packages go before sealed ones.
function stillGood(k, it, lots, key) {
  const [opened, sealed] = life(k, it);
  return lots.map(l => {
    const age = weeksApart(l.w, key), part = it.pack && l.u === it.unit ? l.q % it.pack : 0;
    const q = age > sealed ? 0 : age > opened ? l.q - part : l.q;
    return { ...l, q, check: age > 0 && (sealed <= 1 || (opened <= 1 && part > 0)) };
  }).filter(l => l.q > (l.u === 'ct' ? .45 : Math.max(5, l.u === it.unit ? (it.pack || 0) * .05 : 0)));
}
function take(lots, n, u) { let first = null; for (const l of lots) { if (l.u !== u || l.q <= 0) continue; const t = Math.min(l.q, n); if (t > .001) first ||= l; l.q -= t; n -= t; } return first; }
// Everything on hand when a week starts, worked out from the twelve weeks before it.
function before(key) {
  let food = {}, cooked = {};
  for (let i = 12; i > 0; i--) {
    const k = addDays(key, -7 * i), w = plan(k), use = cooking(w, cooked);
    food = shopping(w, use, food).after;
    for (const [id, u] of Object.entries(use)) cooked[id] = u.lots;
    for (const id of Object.keys(cooked)) { cooked[id] = cooked[id].filter(l => l.q >= .45 && l.d > -77).map(l => ({ q: l.q, d: l.d - 7 })); if (!cooked[id].length) delete cooked[id]; }
  }
  return { food, cooked };
}
const usage = w => cooking(w, before(w.key).cooked);
const groceries = w => { const b = before(w.key); return shopping(w, cooking(w, b.cooked), b.food).list; };

// Works out when each recipe is cooked. Portions on hand are used first. Cooking then covers the next four days.
function cooking(w, carried) {
  const use = {};
  for (const m of w.meals) (use[m.r] ||= { list: [], made: 0, fresh: 0, batches: 0, spare: 0, cook: {}, tag: {}, covers: {}, extra: {}, lots: [] }).list.push(m);
  for (const [id, u] of Object.entries(use)) {
    const y = recipe(id)?.yields || 1, fresh = u.list.filter(m => !m.made && portions(m) > 0);
    let lots = (carried[id] || []).map(l => ({ ...l }));
    u.made = u.list.filter(m => m.made).reduce((t, m) => t + portions(m), 0);
    u.fresh = fresh.reduce((t, m) => t + portions(m), 0);
    u.list.filter(m => m.made).forEach(m => { u.tag[m.id] = 'Already made'; take(lots, portions(m)); });
    if (y === 1) { u.batches = u.fresh; fresh.forEach(m => { u.cook[m.id] = portions(m); }); continue; }
    fresh.forEach((m, i) => {
      if (m.fresh) lots = [];   // someone said the leftovers aren't there
      const p = portions(m), stock = lots.reduce((t, l) => t + l.q, 0);
      if (stock + .1 >= p) {
        const from = take(lots, p);
        u.tag[m.id] = m.d - from.d > 4 ? 'From the freezer' : 'Leftovers';
        if (from.id) u.covers[from.id].push(m);
        return;
      }
      const need = fresh.slice(i).filter(x => x.d <= m.d + 4).reduce((t, x) => t + portions(x), 0) - stock;
      const b = Math.max(1, Math.ceil(need / y * 2 - .1) / 2);   // at least one batch, then half batches
      u.batches += b; u.cook[m.id] = b; u.covers[m.id] = [];
      lots.push({ d: m.d, q: b * y, id: m.id }); take(lots, p);
      u.tag[m.id] = b === 1 ? `Makes ${y}` : `Cook ${mix(b)} batches`;
    });
    u.lots = lots.filter(l => l.q > .001);
    u.spare = u.lots.reduce((t, l) => t + l.q, 0);
    for (const l of u.lots) if (l.id && l.q >= .45) u.extra[l.id] = l.q;
  }
  return use;
}
// The list for a week, and what's left when it's over. Food on hand comes as lots: { u: unit, q: how much, w: week bought }.
function shopping(w, use, food) {
  const all = items(), out = {}, after = {};
  const add = (k, q, unit, name) => {
    const it = all[k];
    if (!it) return;
    const o = out[k] ||= { key: k, it, amt: {}, from: new Set() };
    o.from.add(name);
    if (!it.staple && q) { const u = unit || it.unit; o.amt[u] = (o.amt[u] || 0) + q; }
  };
  for (const [id, u] of Object.entries(use)) {
    const r = recipe(id);
    if (!r) continue;
    if (u.batches) for (const [k, q, unit] of r.batch) add(k, q * u.batches, unit, r.name);
    if (u.fresh + u.made) for (const [k, q, unit] of r.per || []) add(k, q * (u.fresh + u.made), unit, r.name);
  }
  for (const k of new Set([...Object.keys(out), ...Object.keys(food), ...Object.keys(w.have), ...Object.keys(w.bought)])) {
    const it = all[k], g = out[k] || { key: k, it, amt: {} }, h = w.have[k], b = w.bought[k];
    if (!it) continue;
    if (it.staple) { g.got = !!b; g.need = {}; continue; }
    g.need = { ...g.amt };
    // have is true (enough, no amount given) or { n, u }. An amount someone typed beats the one worked out.
    const typed = h && h !== true ? inUnits(it, h.n, h.u) : null;
    const lots = h === true ? [] : typed ? (h.n ? [{ u: typed[0], q: typed[1], w: w.key }] : []) : stillGood(k, it, food[k] || [], w.key);
    g.typed = typed && h.n ? h : null;
    g.has = {};
    for (const l of lots) g.has[l.u] = (g.has[l.u] || 0) + l.q;
    g.check = !typed && lots.some(l => l.check);
    const short = got => Object.fromEntries(Object.entries(g.need).map(([u, q]) => [u, q - (got[u] || 0)]).filter(([u, q]) => q > Math.max(g.need[u] * .01, u === 'ct' ? .05 : 0)));
    const first = h === true ? {} : short(g.has);
    // Ticking something off records how much was bought. Older ticks hold only a name, so they count as the amount that was needed.
    const cart = b ? b.q || toBuy({ it, amt: first }) : {};
    const total = { ...g.has };
    for (const [u, q] of Object.entries(cart)) { total[u] = (total[u] || 0) + q; lots.push({ u, q, w: w.key }); }
    const still = h === true ? {} : short(total);
    g.enough = !Object.keys(first).length && Object.keys(g.need).length > 0;
    g.got = !!b && !g.enough && !Object.keys(still).length;
    g.cart = b && !g.got ? cart : null;
    g.amt = g.got ? first : still;
    g.left = Object.fromEntries(Object.entries(g.need).map(([u, q]) => [u, (g.has[u] || 0) - q]));
    if (h !== true) for (const [u, q] of Object.entries(g.need)) take(lots, q, u);
    const rest = lots.filter(l => l.q > .001).map(({ u, q, w: x }) => ({ u, q, w: x }));
    if (rest.length) after[k] = rest;
  }
  return { list: Object.values(out).sort((a, b) => a.it.name.localeCompare(b.it.name)), after };
}
const packs = (q, pack) => Math.max(1, Math.ceil(q / pack - .05));
const toBuy = g => Object.fromEntries(Object.entries(g.amt).map(([u, q]) => [u, u === g.it.unit && g.it.pack ? packs(q, g.it.pack) * g.it.pack : u === 'ct' ? packs(q, 1) : q]));
const howMuch = o => Object.entries(o).filter(([, q]) => q > 0).map(([u, q]) => qty(q, u)).join(' + ');
// Turns "2 tubs" or "8 oz" into the unit the shopping amounts use.
const inUnits = (it, n, u) => u === 'pack' ? (it.pack ? [it.unit, n * it.pack] : null) : it.unit === 'g' && GRAMS[u] ? ['g', n * GRAMS[u]] : it.unit === 'g' && u === 'cup' && it.cup ? ['g', n * it.cup] : [u, n];
const qty = (q, u) => u === 'ct' ? tidy(q) : `${tidy(q)} ${u}`.trim();
const hasText = (it, h) => h.u === 'pack' ? `${tidy(h.n)} ${plural(it.word, h.n <= 1 ? 1 : 2)}` : h.u === 'cup' ? `${tidy(h.n)} ${h.n <= 1 ? 'cup' : 'cups'}` : qty(h.n, h.u);
const plural = (w, n) => n === 1 ? w : w === 'loaf' ? 'loaves' : /(x|ch|sh)$/.test(w) ? w + 'es' : w + 's';
const tidy = n => n >= 10 ? Math.round(n).toLocaleString() : String(Math.round(n * 100) / 100);
function amount(g) {
  const it = g.it, buy = [], need = [];
  for (const [u, q] of Object.entries(g.amt)) {
    if (u === it.unit && it.pack) {
      const n = packs(q, it.pack);
      buy.push(`${n} ${plural(it.word, n)} (${it.size})`);
    } else buy.push(u === 'ct' ? String(packs(q, 1)) : `${tidy(q)} ${u}`.trim());
  }
  const has = howMuch(g.has || {});
  for (const [u, q] of Object.entries(g.need)) if (has || g.cart || (u === it.unit && it.pack)) need.push(qty(q, u));
  return { buy: buy.join(' + '), need: need.length ? ['need ' + need.join(' + '), g.typed ? `have ${hasText(it, g.typed)}` : has ? `${has} left over${g.check ? ' (check it’s still good)' : ''}` : '', g.cart ? `${howMuch(g.cart)} bought` : ''].filter(Boolean).join(', ') : '' };
}
// Scales the amounts written in an ingredient line. Can and pack sizes in brackets, like (15 oz), stay as they are.
function scaleLine(line, f) {
  if (Math.abs(f - 1) < .01) return line;
  const N = '(\\d+\\s*[½⅓⅔¼¾⅛⅜⅝⅞]|\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+(?:\\.\\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞])';
  const small = n => n < .2 ? n > .1 ? '⅛' : 'a pinch of' : mix(n);
  return line.replace(/\(([^)]*)\)/g, (all, x) => /\d\s*g\b(?! protein)/.test(x) ? '(' + x.replace(/([\d.,]+)\s*(g|oz)\b(?! protein)/g, (_, n, u) => { const v = +n.replace(/,/g, '') * f; return (u === 'g' && v >= 5 ? Math.round(v) : Math.round(v * 10) / 10) + ' ' + u; }) + ')' : all)
    .replace(new RegExp('(^|: |, | and | plus | from )' + N + '(?=\\s)(?!\\s*(?:g|oz)\\s*(?:pack|can|jar|protein))', 'g'), (_, a, n) => a + small(toNum(n) * f))
    .replace(new RegExp(N + ' (block|can|cup|slice|scoop|egg|banana|tortilla|bun|carrot|onion)(s?)\\b', 'g'), (_, n, u) => `${n} ${u}${toNum(n) > 1.05 ? 's' : ''}`);
}

/* ---------- drawing ---------- */
function render() {
  document.body.classList.toggle('out', !ME);
  if (!ME) return;
  document.body.dataset.tab = tab;
  $('#grp').textContent = group().name;
  $('#me').textContent = ME.user.name.slice(0, 1).toUpperCase();
  document.querySelectorAll('nav button').forEach(b => b.dataset.v === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('#main').innerHTML = { today: todayView, week: weekView, groceries: listView, recipes: recipesView }[tab]();
  if (tab === 'recipes') recipeCards();
}
const weekBar = (title, extra) => `<div class="bar"><div class="ttl"><h2>${title}</h2><p>${nice(week)} – ${nice(addDays(week, 6))}</p></div>
  <div class="step noprint"><button data-a="week" data-v="-7" aria-label="Previous week">‹</button><button data-a="week" data-v="0"${week === monday() ? ' disabled' : ''}>This week</button><button data-a="week" data-v="7" aria-label="Next week">›</button></div>${extra}</div>`;
let onPaper = false;   // printed pages use names, since anyone might read them
const label = x => x.id === ME.user.id && !onPaper ? 'Me' : x.name;
const eats = m => eaters(m).find(x => x.id === viewer);
const people = () => members().length < 2 ? '' : `<div class="seg noprint" role="group" aria-label="Show">${members().map(m => `<button data-a="viewer" data-v="${esc(m.id)}" aria-pressed="${m.id === viewer}">${esc(label(m))}</button>`).join('')}</div>`;
// What to say under a meal: who it's for when that isn't everyone, then the cooking note.
function mealNote(m, use, long) {
  const who = eaters(m), u = use[m.r], cook = u.cook[m.id], tag = u.tag[m.id], covers = u.covers[m.id] || [];
  const names = members().length > 1 && (m.who || !who.length) ? who.length ? (long ? 'For ' : '') + who.map(x => long && x.id === ME.user.id ? 'me' : label(x)).join(', ') : 'Nobody' : '';
  const also = long && covers.length ? 'Also covers ' + covers.map(x => `${DAYS[x.d]} ${SLOTS.find(y => y[0] === x.s)[1].toLowerCase()}${x.d - m.d > 4 ? ' (freeze it)' : ''}`).join(', ') : '';
  const doing = !tag ? '' : !long || !cook ? long && (tag === 'Leftovers' || tag === 'From the freezer') ? tag + ', nothing to cook' : tag : cook === 1 ? 'Cook 1 batch' : `Cook ${mix(cook)} batches`;
  return [names, m.plus ? `+${mix(m.plus)} guest${m.plus > 1 ? 's' : ''}` : '', doing, also, long && u.extra[m.id] ? `${mix(u.extra[m.id])} extra portion${u.extra[m.id] > 1.05 ? 's' : ''}: eat by ${DAYS[(m.d + 4) % 7]} or freeze` : ''];
}
function dayTotals(w, d) {
  const t = { cal: 0, protein: 0, sodium: 0, unknown: 0, any: false };
  for (const m of w.meals) {
    const r = m.d === d && recipe(m.r), x = r && eats(m);
    if (!x) continue;
    t.any = true;
    if (r.cal == null) t.unknown++;
    for (const k of ['cal', 'protein', 'sodium']) t[k] += (r[k] || 0) * sizeOf(m, x);
  }
  return t;
}
const spareNote = use => {
  const l = Object.entries(use).map(([id, u]) => u.spare >= .5 && recipe(id) ? `${recipe(id).name} (${mix(u.spare)})` : '').filter(Boolean);
  return l.length ? `<p class="note noprint">Extra portions this week: ${esc(l.join(', '))}. Eat them within four days or freeze them. They’re used first the next time you plan that meal.</p>` : '';
};
const nameFor = m => recipe(m.r)?.name || 'Deleted recipe';

// One pot of rice covers the week. It's made the day it's first needed, or the evening before when that's breakfast or lunch.
function ricePot(key) {
  const w = plan(key), use = usage(w), eat = [];
  const dry = l => (l || []).filter(b => b[0] === 'dryrice').reduce((t, b) => t + b[1], 0);
  for (const m of w.meals) {
    const r = recipe(m.r), g = r ? dry(r.per) * portions(m) + dry(r.batch) * (use[m.r].cook[m.id] || 0) : 0;
    if (g) eat.push({ m, g });
  }
  if (!eat.length) return null;
  const on = eat[0].m.d - (['breakfast', 'lunch'].includes(eat[0].m.s) ? 1 : 0), g = eat.reduce((t, x) => t + x.g, 0);
  const when = l => [...new Set(l.map(x => `${DAYS[x.m.d]} ${SLOTS.find(y => y[0] === x.m.s)[1].toLowerCase()}`))].join(', '), late = eat.filter(x => x.m.d > on + 4);
  return { on, text: `Rice cooker: make ${g < 90 ? '½ cup (93 g)' : `${mix(g / 185)} cup${g > 194 ? 's' : ''} (${Math.round(g)} g)`} dry rice for ${when(eat)}. ${g < 90 ? 'That’s more than you need, but small amounts cook badly. Freeze the extra.' : late.length ? `Freeze the rice for ${when(late)} and chill the rest.` : 'Chill what you don’t eat right away.'}` };
}

function todayView() {
  const w = plan(), use = usage(w), i = openDay(), date = addDays(week, i), now = iso(new Date());
  const t = dayTotals(w, i), mine = viewer === ME.user.id, goal = target('cal');
  const all = w.meals.filter(m => m.d === i), dinners = all.filter(m => m.s === 'dinner'), main = dinners.find(eats) || dinners[0];
  const title = date === now ? 'Today' : date === addDays(now, 1) ? 'Tomorrow' : LONG[i];
  const hero = main ? `<button class="hero" data-a="meal" data-id="${esc(main.id)}"><small>${esc(['Dinner', recipe(main.r)?.time].filter(Boolean).join(', '))}</small><b>${esc(nameFor(main))}</b>${mealNote(main, use, true).filter(Boolean).map(x => `<span>${esc(x)}</span>`).join('')}</button>`
    : `<button class="hero none" data-a="pick" data-d="${i}" data-s="dinner"><b>Plan dinner</b></button>`;
  const line = (m, l) => {
    const r = recipe(m.r), x = eats(m), note = mealNote(m, use, true).filter(Boolean).join('. ');
    return `<button class="line${x ? '' : ' other'}" data-a="meal" data-id="${esc(m.id)}"><span><small>${esc(l)}</small><b>${esc(nameFor(m))}</b>${note ? `<small>${esc(note)}</small>` : ''}</span>${r?.cal != null ? `<i>${Math.round(r.cal * (x ? sizeOf(m, x) : 1))} cal</i>` : ''}</button>`;
  };
  const rows = SLOTS.map(([s, l]) => {
    const list = all.filter(m => m.s === s && m !== main);
    if (list.length) return list.map(m => line(m, s === 'extra' ? 'Extra' : l)).join('');
    return s === 'dinner' || s === 'extra' ? '' : `<button class="line blank" data-a="pick" data-d="${i}" data-s="${s}">Add ${l.toLowerCase()}</button>`;
  }).join('');
  const next = i < 6 ? w : plan(addDays(week, 7)), nu = i < 6 ? use : usage(next);
  const thaw = [...new Set(next.meals.filter(m => m.d === (i + 1) % 7 && nu[m.r].tag[m.id] === 'From the freezer').map(nameFor))];
  const rice = [ricePot(week), i === 6 && ricePot(addDays(week, 7))].filter((p, n) => p && p.on === (n ? -1 : i));
  const strip = DAYS.map((d, n) => { const k = addDays(week, n); return `<button data-a="day" data-v="${n}"${n === i ? ' aria-current="date"' : ''}${k === now ? ' class="now"' : ''} aria-label="${LONG[n]}, ${nice(k)}"><small>${d}</small><b>${+k.slice(8)}</b><span>${esc(w.meals.filter(m => m.d === n && m.s === 'dinner').sort((a, b) => !!eats(b) - !!eats(a)).slice(0, 1).map(nameFor)[0] || 'No dinner yet')}</span></button>`; }).join('');
  return `<div class="home"><div class="strip"><button class="arr" data-a="week" data-v="-7" aria-label="Previous week">‹</button>${strip}<button class="arr" data-a="week" data-v="7" aria-label="Next week">›</button></div>
    <section class="dayv"><div class="top"><div class="ttl"><h2>${title}</h2><p>${title === LONG[i] ? '' : LONG[i] + ', '}${nice(date)}${date === now ? '' : ' <button class="link" data-a="today">Back to today</button>'}</p></div>${people()}</div>
      ${all.length ? `<div class="sum"><span><b>${Math.round(t.cal).toLocaleString()}</b>${mine ? ` of ${goal.toLocaleString()}` : ''} cal</span><span>${Math.round(t.protein)} g protein</span><span>${Math.round(t.sodium).toLocaleString()} mg sodium</span></div>
      ${mine ? `<div class="meter" aria-hidden="true"><i style="width:${Math.min(100, t.cal / goal * 100)}%"></i></div>` : ''}${t.unknown ? `<p class="tot">${t.unknown} without numbers</p>` : ''}` : w.meals.length ? '' : `<div class="start"><p>Nothing is planned this week.</p><button class="main" data-a="fill">Fill the week</button></div>`}
      ${askPush()}${rice.map(p => `<p class="note thaw">${esc(p.text)}</p>`).join('')}${thaw.length ? `<p class="note thaw">For tomorrow, move ${esc(thaw.join(' and '))} from the freezer to the fridge.</p>` : ''}${hero}<div class="lines">${rows}</div><button class="more" data-a="pick" data-d="${i}" data-s="extra">Add something else</button></section>
    <aside class="side" aria-label="Groceries">${sideList(w)}</aside></div>`;
}
function sideList(w) {
  const list = groceries(w).filter(g => !owned(w, g) && !g.it.staple), own = w.custom;
  if (!list.length && !own.length) return '<h2>Groceries</h2><p class="empty">Plan some meals and your list appears here.</p>';
  const got = list.filter(g => g.got).length + own.filter(c => c.bought).length;
  return `<div class="top"><h2>Groceries</h2><button class="link" data-a="tab" data-v="groceries">Full list</button></div><p class="tot">${got} of ${list.length + own.length} in the cart, not counting staples</p>`
    + AISLES.map(a => { const l = list.filter(g => (AISLES.includes(g.it.aisle) ? g.it.aisle : 'Other') === a); return l.length ? `<h3>${esc(a)}</h3>` + l.map(g => `<label class="${g.got ? 'done' : ''}"><input type="checkbox" data-a="bought" data-k="${esc(g.key)}"${g.got ? ' checked' : ''}><span>${esc(g.it.name)}<small>${esc(amount(g).buy)}</small></span></label>`).join('') : ''; }).join('')
    + (own.length ? '<h3>Added by hand</h3>' + own.map(c => `<label class="${c.bought ? 'done' : ''}"><input type="checkbox" data-a="cbought" data-k="${esc(c.id)}"${c.bought ? ' checked' : ''}><span>${esc(c.name)}</span></label>`).join('') : '');
}

function weekView() {
  const w = plan(), use = usage(w), now = iso(new Date());
  const cell = (i, s, l) => `<td>${w.meals.filter(m => m.d === i && m.s === s).map(m => { const note = mealNote(m, use).filter(Boolean).join(', '); return `<button class="cell${eats(m) ? '' : ' other'}" data-a="meal" data-id="${esc(m.id)}">${esc(nameFor(m))}${note ? `<small>${esc(note)}</small>` : ''}</button>`; }).join('')}<button class="plus noprint" data-a="pick" data-d="${i}" data-s="${s}" aria-label="Add ${l.toLowerCase()} on ${LONG[i]}">+</button></td>`;
  const rows = DAYS.map((d, i) => {
    const k = addDays(week, i), t = dayTotals(w, i), mine = w.meals.filter(m => m.d === i && eats(m)), of = s => mine.filter(m => m.s === s).map(nameFor).join(', ');
    const cal = t.any ? Math.round(t.cal).toLocaleString() : '';
    return { table: `<tr${k === now ? ' class="now"' : ''}><th scope="row"><button class="link" data-a="day" data-v="${i}"><b>${d}</b> ${+k.slice(8)}</button></th>${SLOTS.map(([s, l]) => cell(i, s, l)).join('')}<td class="n">${cal}${t.any ? `<small>${Math.round(t.protein)} g protein</small>` : ''}</td></tr>`,
      list: `<button class="wk${k === now ? ' now' : ''}" data-a="day" data-v="${i}"><span class="dt"><small>${d}</small><b>${+k.slice(8)}</b></span><span class="ml"><b>${esc(of('dinner') || 'No dinner yet')}</b>${['breakfast', 'lunch'].map(of).filter(Boolean).map(x => `<small>${esc(x)}</small>`).join('')}</span><i>${cal}</i></button>` };
  });
  return weekBar('Week', `<div class="acts noprint"><button class="main" data-a="fill">Fill week</button><button data-a="print" data-v="week">Print</button></div>`) + people() + spareNote(use)
    + `<div class="wlist noprint">${rows.map(r => r.list).join('')}</div><div class="wtable"><table><thead><tr><th scope="col">Day</th>${SLOTS.map(x => `<th scope="col">${x[1]}</th>`).join('')}<th scope="col">Calories</th></tr></thead><tbody>${rows.map(r => r.table).join('')}</tbody></table></div>`;
}

// A staple bought in an earlier week is still in the cupboard until someone says it ran out.
const owned = (w, g) => { const p = S.pantry[g.key]; return g.it.staple ? p === true || (p?.w && p.w < w.key) : w.have[g.key] === true || g.enough; };
let having = '';   // the item whose amount is being entered
function haveDialog(key) {
  const w = plan(), g = groceries(w).find(x => x.key === key);
  if (!g) return;
  having = key;
  const it = g.it, kept = howMuch(g.has), h = g.typed || (kept ? (([u, q]) => ({ n: Math.round(q * 100) / 100, u }))(Object.entries(g.has)[0]) : null), units = [];
  for (const u of Object.keys(g.need)) {
    if (u !== it.unit) units.push([u, u === 'ct' ? 'count' : u || 'amount']);
    else {
      units.push([u, u === 'g' ? 'grams' : u === 'ct' ? 'count' : u]);
      if (u === 'g') units.push(['oz', 'ounces'], ['lb', 'pounds']);
      if (u === 'g' && it.cup) units.push(['cup', 'cups']);
      if (it.pack > 1) units.push(['pack', `${plural(it.word, 2)} (${it.size})`]);
    }
  }
  // Canned goods are counted by drained weight, so the weight on the label would be too much.
  const label = parseFloat(it.size) * (/^[\d.]+ oz/.test(it.size || '') ? GRAMS.oz : 0), drained = it.unit === 'g' && it.pack && label > it.pack * 1.15;
  open(it.name, `<form data-f="have"><p>This week needs <b>${esc(Object.entries(g.need).map(([u, q]) => qty(q, u)).join(' + '))}</b>${it.pack > 1 && g.need[it.unit] ? ` (${tidy(g.need[it.unit] / it.pack)} ${esc(plural(it.word, g.need[it.unit] <= it.pack ? 1 : 2))})` : ''}.${kept && !g.typed ? ` You should have ${esc(kept)} left over.` : ''}</p>
    <div class="amt"><label class="f">You have<input name="n" type="text" inputmode="decimal" autocomplete="off" value="${h ? h.n : ''}" placeholder="0"></label><label class="f">Unit<select name="u">${units.map(([v, l]) => `<option value="${esc(v)}"${v === h?.u ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
    ${drained ? `<p class="hint">Weights here are drained. One ${esc(it.word)} is about ${it.pack} g.</p>` : ''}<p id="left" class="left" role="status"></p>
    <div class="acts"><button class="main">Save</button><button type="button" data-a="haveall" data-k="${esc(key)}">I have enough</button>${h ? `<button type="button" data-a="unhave" data-k="${esc(key)}">I don’t have any</button>` : ''}</div></form>`);
  drawLeft(); $('#dlg [name=n]').focus();
}
function typedAmount() {
  const f = $('#dlg form[data-f=have]').elements, t = f.n.value.trim().replace(/(\d),(?=\d{3}(\D|$))/g, '$1').replace(',', '.');
  const n = /^[\d.\s/½⅓⅔¼¾⅛⅜⅝⅞]+$/.test(t) ? toNum(t) : t ? NaN : 0;
  return { n: isFinite(n) && n < 1e6 ? Math.round(n * 1000) / 1000 : NaN, u: f.u.value };
}
function drawLeft() {
  const h = typedAmount(), out = $('#left');
  if (!h.n) { out.textContent = Number.isNaN(h.n) ? 'Enter a number, like 1.5' : ''; return; }
  const w = plan(), g = groceries({ ...w, have: { ...w.have, [having]: h }, bought: { ...w.bought, [having]: undefined } }).find(x => x.key === having);
  out.textContent = !g ? '' : g.enough ? `That’s enough${g.left[g.it.unit] > (g.it.unit === 'ct' ? .05 : 1) ? `, with ${qty(g.left[g.it.unit], g.it.unit)} to spare` : ''}. Nothing to buy.` : `You’re ${Object.entries(g.amt).map(([u, q]) => qty(q, u)).join(' + ')} short. Buy ${amount(g).buy}.`;
}
const by = v => { const id = v?.by || v; return members().length > 1 && typeof id === 'string' && id !== ME.user.id ? `${nameOf(id)} got this` : ''; };
// Shopping that was never ticked off can't leave anything over, so offer to fix that in one tap.
function untracked(w) {
  const k = addDays(w.key, -7), old = plan(k);
  if (!w.meals.length || store.get('mp-skip', []).includes(gid + k) || Object.keys(old.bought).length || Object.keys(old.have).length) return '';
  if (!groceries(old).some(g => !g.it.staple && !owned(old, g))) return '';
  return `<div class="note noprint"><p>Nothing is ticked off for ${nice(k)} – ${nice(addDays(k, 6))}, so leftovers from that week aren’t counted.</p><div class="acts"><button data-a="allgot" data-v="${k}">I bought it all</button><button data-a="skipweek" data-v="${k}">I didn’t shop</button></div></div>`;
}
function leftAfter() {
  const key = addDays(week, 7), b = before(key), all = items();
  const rows = [...Object.entries(b.cooked).filter(([id]) => recipe(id)).map(([id, l]) => { const n = l.reduce((t, x) => t + x.q, 0); return [recipe(id).name, `${mix(n)} cooked portion${n > 1.05 ? 's' : ''}`]; }),
    ...Object.entries(b.food).map(([k, l]) => { const o = {}; for (const x of stillGood(k, all[k], l, key)) o[x.u] = (o[x.u] || 0) + x.q; return [all[k].name, howMuch(o)]; }).filter(x => x[1]).sort((x, y) => x[0].localeCompare(y[0]))];
  return rows.length ? `<details class="noprint" data-s="mp-left"${store.get('mp-left', false) ? ' open' : ''}><summary>Left after this week (${rows.length})</summary><p class="hint">Next week’s list already takes these off.</p><div class="cols">${rows.map(([n, q]) => `<div class="item"><label><span>${esc(n)}<small>${esc(q)}</small></span></label></div>`).join('')}</div></details>` : '';
}
function listView() {
  const w = plan(), list = groceries(w), group = members().length > 1;
  const buy = list.filter(g => !owned(w, g)), have = list.filter(g => owned(w, g));
  const total = buy.length + w.custom.length;
  const done = buy.filter(g => g.got).length + w.custom.filter(c => c.bought).length;
  const row = g => {
    const a = amount(g), got = g.got, sub = (got && by(w.bought[g.key])) || [a.need, 'for ' + [...g.from].join(', ')].filter(Boolean).join(', '), some = g.typed || howMuch(g.has || {});
    return `<div class="item${got ? ' done' : ''}"><label><input type="checkbox" data-a="bought" data-k="${esc(g.key)}"${got ? ' checked' : ''}><span>${esc(g.it.name)}${a.buy ? ` – <b>${esc(a.buy)}${g.cart ? ' more' : ''}</b>` : ''}<small>${esc(sub)}</small></span></label><button data-a="have" data-k="${esc(g.key)}" aria-label="${some ? `Change how much ${esc(g.it.name)} you have` : `I already have ${esc(g.it.name)}`}">${some ? 'Edit' : 'Have it'}</button></div>`;
  };
  const kept = g => {
    const text = g.it.staple || w.have[g.key] === true ? '' : amount(g).need;
    return `<div class="item"><label><span>${esc(g.it.name)}${text ? `<small>${esc(text)}</small>` : ''}</span></label>${text ? `<button data-a="have" data-k="${esc(g.key)}" aria-label="Change how much ${esc(g.it.name)} you have">Edit</button>` : `<button data-a="unhave" data-k="${esc(g.key)}" aria-label="Put ${esc(g.it.name)} back on the list">${g.it.staple ? 'Ran out' : 'Put back'}</button>`}</div>`;
  };
  const section = (name, html) => html ? `<section class="aisle"><h3>${esc(name)}</h3>${html}</section>` : '';
  return weekBar('Groceries', `<div class="acts noprint">${done < total ? '<button data-a="allgot">Got it all</button>' : ''}<button data-a="copy">Copy list</button><button data-a="print" data-v="list">Print</button></div>`)
    + untracked(w)
    + `<form class="addrow noprint" data-f="custom"><input name="name" placeholder="Add something else" aria-label="Add something else" maxlength="120" autocomplete="off"><button class="main">Add</button></form>`
    + (total ? `<p class="tot">${done} of ${total} in the cart${group ? `. For ${esc(members().map(m => m.name).join(', '))}` : ''}</p><div class="meter" aria-hidden="true"><i style="width:${done / total * 100}%"></i></div><div class="cols">`
      + AISLES.map(a => section(a === 'Staples' ? 'Staples (lasts for weeks)' : a, buy.filter(g => (AISLES.includes(g.it.aisle) ? g.it.aisle : 'Other') === a).map(row).join(''))).join('')
      + section('Added by hand', w.custom.map(c => `<div class="item${c.bought ? ' done' : ''}"><label><input type="checkbox" data-a="cbought" data-k="${esc(c.id)}"${c.bought ? ' checked' : ''}><span>${esc(c.name)}${by(c.bought) ? `<small>${esc(by(c.bought))}</small>` : ''}</span></label><button data-a="cdel" data-k="${esc(c.id)}">Remove</button></div>`).join('')) + `</div>`
      : `<p class="empty">${list.length ? 'You have everything you need.' : 'Plan some meals and your list appears here.'}</p>`)
    + (have.length ? `<details data-s="mp-have"${store.get('mp-have', false) ? ' open' : ''}><summary>Already have (${have.length})</summary><div class="cols">${have.map(kept).join('')}</div></details>` : '') + leftAfter();
}

function recipesView() {
  return `<div class="bar"><div class="ttl"><h2>Recipes</h2></div><div class="acts"><button class="main" data-a="import">Add recipes</button><button data-a="printbook" id="pbook">Print all</button></div></div>
    <div class="filters"><input id="find" type="search" placeholder="Search recipes or ingredients" aria-label="Search recipes" value="${esc(find)}">
    <select id="kind" aria-label="Meal type"><option value="">All meals</option>${SLOTS.map(([k, l]) => `<option value="${k}"${kind === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div><div id="cards" class="cards"></div>`;
}
const facts = r => [r.time, r.cal != null ? `${r.cal} cal` : '', r.protein != null ? `${r.protein} g protein` : ''].filter(Boolean).join(', ');
function matches(slot, text) {
  const q = text.toLowerCase().trim(), it = items();
  return Object.values(recipes()).filter(r => (!slot || r.slots.includes(slot))
    && (!q || `${r.name} ${r.title} ${(r.lines || []).join(' ')} ${r.batch.map(b => it[b[0]]?.name).join(' ')}`.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name));
}
function recipeCards() {
  const list = matches(kind, find);
  $('#pbook').textContent = kind || find.trim() ? `Print these ${list.length}` : 'Print all';
  $('#pbook').disabled = !list.length;
  $('#cards').innerHTML = list.map(r => `<button class="rec" data-a="view" data-id="${esc(r.id)}"><b>${esc(r.title)}</b><small>${esc(facts(r))}</small></button>`).join('') || `<p class="empty">No recipes match.</p>`;
}

/* ---------- dialogs ---------- */
function open(title, body) {
  const d = $('#dlg');
  d.innerHTML = `<div class="dh"><h2 id="dlgt">${esc(title)}</h2><button data-a="close">Close</button></div><div class="db">${body}</div>`;
  if (!d.open) d.showModal();
  d.scrollTop = 0;
}
const close = () => { if ($('#dlg').open) $('#dlg').close(); };
let toastTimer;
function toast(t) { $('#toast').textContent = t; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 3500); }

const whoBoxes = (ids, note = '') => members().length < 2 ? '' : `<fieldset class="who"><legend>${note || 'Who’s eating'}</legend><div class="types">${members().map(m => `<label class="check"><input type="checkbox" name="who" value="${esc(m.id)}"${ids.includes(m.id) ? ' checked' : ''}>${esc(m.id === ME.user.id ? 'Me' : m.name)}</label>`).join('')}</div></fieldset>`;
const chosen = () => members().length < 2 ? members().map(m => m.id) : [...document.querySelectorAll('#dlg [name=who]:checked')].map(x => x.value);
let picking = null;
function pick(d, s) {
  picking = { d, s };
  open(`Add to ${LONG[d]}`, `<label class="f">Meal<select id="picks-slot">${SLOTS.map(([k, l]) => `<option value="${k}"${k === s ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` + whoBoxes(members().map(m => m.id)) + `<input id="pickq" type="search" placeholder="Search" aria-label="Search recipes"><label class="check"><input type="checkbox" id="pickall"> Show every recipe</label><div id="picks"></div>`);
  pickList();
}
function pickList() {
  $('#picks').innerHTML = matches($('#pickall').checked ? '' : picking.s, $('#pickq').value).map(r => `<button class="pick" data-a="put" data-id="${esc(r.id)}"><span>${esc(r.name)}</span><small>${esc(facts(r))}</small></button>`).join('') || `<p class="empty">No recipes match.</p>`;
}
const http = u => /^https?:\/\//i.test(u || '');
const TOSERVE = /^for each (?:serving|meal):\s*/i;
function linesFor(r, batch = 1, serve = 1) {
  const it = items(), row = f => ([k, q, u]) => `${q ? tidy(q * f) + ' ' + (u || it[k]?.unit || '').replace(/^ct$/, '') + ' ' : ''}${it[k]?.name || k}`;
  const same = Math.abs(batch - 1) < .01 && Math.abs(serve - 1) < .01;
  const lines = r.lines?.length ? r.lines.map(l => same ? l : TOSERVE.test(l) ? `To serve (${mix(serve)} portions): ` + scaleLine(l.replace(TOSERVE, ''), serve) : scaleLine(l, batch)) : [...r.batch.map(row(batch)), ...(r.per || []).map(row(serve))];
  return { same, lines };
}
function details(r, batch = 1, serve = 1, heading = 'Ingredients') {
  const { same, lines } = linesFor(r, batch, serve);
  return `<p>${esc([facts(r), r.sodium != null ? `${r.sodium.toLocaleString()} mg sodium` : ''].filter(Boolean).join(', '))}${r.yields > 1 ? `<br>One batch makes ${r.yields} portions. Numbers are for one.` : ''}</p>
    <h3>${esc(heading)}</h3><ul>${lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`
    + (r.steps?.length ? `<h3>Steps</h3>${same ? '' : '<p>Amounts mentioned in the steps are for the recipe as written.</p>'}<ol>${r.steps.map(l => `<li>${esc(l)}</li>`).join('')}</ol>` : '')
    + (r.notes || []).map(n => `<p>${esc(n)}</p>`).join('')
    + (http(r.source?.url) ? `<p><a href="${esc(r.source.url)}" target="_blank" rel="noopener noreferrer">${esc(r.source.text || r.source.name || 'Original recipe')}</a></p>` : '');
}
// ---------- printing ----------
// Pages are built in #sheet, which only shows on paper.
function toPaper(html) {
  $('#sheet').innerHTML = html;
  document.body.classList.add('printing');
  close();
  // Some phones build the preview after print() returns, so the pages stay until the app is used again.
  const done = () => { document.body.classList.remove('printing'); $('#sheet').innerHTML = ''; removeEventListener('pointerdown', done); removeEventListener('keydown', key); };
  const key = e => { if (!e.ctrlKey && !e.metaKey) done(); };
  addEventListener('pointerdown', done); addEventListener('keydown', key);
  window.print();
}
const weekName = k => `${nice(k)} – ${nice(addDays(k, 6))}`;
const dateOf = (k, m) => `${DAYS[m.d]} ${nice(addDays(k, m.d))} ${SLOTS.find(x => x[0] === m.s)[1].toLowerCase()}`;
function paperWeek(k) {
  const w = plan(k), use = usage(w), slots = SLOTS.filter(([x]) => x !== 'extra' || w.meals.some(m => m.s === x)), who = members().find(x => x.id === viewer);
  const cell = (d, x) => w.meals.filter(m => m.d === d && m.s === x).map(m => { const n = mealNote(m, use).filter(Boolean).join(', '); return `<p>${esc(nameFor(m))}${n ? `<small>${esc(n)}</small>` : ''}</p>`; }).join('');
  const rows = DAYS.map((d, i) => { const t = dayTotals(w, i); return `<tr><th>${d}<small>${nice(addDays(k, i))}</small></th>${slots.map(([x]) => `<td>${cell(i, x)}</td>`).join('')}<td class="n">${t.any ? Math.round(t.cal).toLocaleString() : ''}</td></tr>`; }).join('');
  const pot = ricePot(k), next = ricePot(addDays(k, 7)), todo = [];
  if (pot) todo.push([Math.max(pot.on, -1), pot.text]);
  if (next?.on === -1) todo.push([6, next.text]);
  for (const m of w.meals) if (use[m.r].tag[m.id] === 'From the freezer') todo.push([m.d - 1, `Move ${nameFor(m)} from the freezer to the fridge for ${DAYS[m.d]}.`]);
  for (const m of w.meals) { const n = use[m.r].extra[m.id]; if (n) todo.push([m.d, `${nameFor(m)} makes ${mix(n)} extra. Eat by ${DAYS[(m.d + 4) % 7]} or freeze.`]); }
  return `<section class="pg land"><h1>${weekName(k)}</h1><table><thead><tr><th>Day</th>${slots.map(x => `<th>${x[1]}</th>`).join('')}<th>Calories${members().length > 1 ? `<small>${esc(who.name)}</small>` : ''}</th></tr></thead><tbody>${rows}</tbody></table>${todo.length ? `<ul class="todo">${todo.sort((a, b) => a[0] - b[0]).map(([d, t]) => `<li><b>${d < 0 ? 'Sun before' : DAYS[d]}:</b> ${esc(t)}</li>`).join('')}</ul>` : ''}</section>`;
}
const paperBlank = () => `<section class="pg land blankwk"><h1>Week of</h1><table><thead><tr><th>Day</th>${SLOTS.filter(x => x[0] !== 'extra').map(x => `<th>${x[1]}</th>`).join('')}</tr></thead><tbody>${DAYS.map(d => `<tr><th>${d}</th>${'<td></td>'.repeat(SLOTS.length - 1)}</tr>`).join('')}</tbody></table></section>`;
function paperList(k, later) {
  const w = plan(k), list = groceries(w).filter(g => !owned(w, g) && !g.got), mine = w.custom.filter(c => !c.bought);
  const group = (name, l) => l.length ? `<div class="grp"><h3>${esc(name)}</h3>${l.map(t => `<div class="tick">${t}</div>`).join('')}</div>` : '';
  const body = AISLES.map(a => group(a, list.filter(g => (AISLES.includes(g.it.aisle) ? g.it.aisle : 'Other') === a).map(g => { const b = amount(g).buy; return `${esc(g.it.name)}${b ? `, <b>${esc(b)}</b>` : ''}`; }))).join('') + group('Added by hand', mine.map(c => esc(c.name)));
  return `<section class="pg"><h1>Groceries, ${weekName(k)}</h1>${later ? '<p>Assumes you bought everything on the earlier list.</p>' : ''}${body ? `<div class="ticks">${body}</div>` : '<p>Nothing left to buy.</p>'}</section>`;
}
// One recipe card. n is batches, or portions for recipes that make one.
function paperCard(r, n = 1, serve = 1, when = '') {
  const { same, lines } = linesFor(r, n, serve);
  const makes = r.yields > 1 ? same ? `makes ${r.yields}` : `${mix(n)} batches, makes ${mix(n * r.yields)}` : same ? '' : `${mix(n)} portions`;
  return `<article><h2>${esc(r.title)}</h2><p class="f1">${esc([r.time, makes, r.cal != null ? `${r.cal} cal` : '', r.protein != null ? `${r.protein} g protein` : '', r.sodium != null ? `${r.sodium.toLocaleString()} mg sodium` : ''].filter(Boolean).join(' · '))}${r.yields > 1 || !same ? ' per portion' : ''}</p>${when ? `<p class="when">${esc(when)}</p>` : ''}
    <div class="two"><ul>${lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul><div><ol>${(r.steps || []).map(l => `<li>${esc(l)}</li>`).join('')}</ol>${same ? '' : '<p class="src">Amounts in the steps are for the recipe as written.</p>'}</div></div>${(r.notes || []).map(x => `<p>${esc(x)}</p>`).join('')}${r.source ? `<p class="src">${esc(r.source.text || r.source.name || r.source.url || '')}</p>` : ''}</article>`;
}
const paperSimple = l => l.length ? `<article><h2>No recipe needed</h2><table><tbody>${l.map(r => `<tr><td>${esc(r.title)}</td><td>${esc(linesFor(r).lines.join(', '))}</td><td class="n">${r.cal != null ? `${r.cal} cal` : ''}</td></tr>`).join('')}</tbody></table></article>` : '';
const hasSteps = r => r.steps?.length > 0;
function paperBook(list, title) {
  const groups = SLOTS.map(([k, l]) => [l === 'Lunch' ? 'Lunches' : l.replace(/([^s])$/, '$1s'), list.filter(r => hasSteps(r) && r.slots[0] === k)]).filter(x => x[1].length);
  return `<section class="pg book"><h1>${esc(title)}</h1>${groups.map(([l, rs]) => `${groups.length > 1 ? `<h2 class="cat">${l}</h2>` : ''}${rs.map(r => paperCard(r)).join('')}`).join('')}${paperSimple(list.filter(r => !hasSteps(r)))}</section>`;
}
// The recipes used in these weeks. The same recipe cooked in two sizes gets a card for each.
function paperRecipes(weeks, planned) {
  const cards = new Map();
  for (const k of weeks) {
    const w = plan(k), use = usage(w);
    for (const m of w.meals) {
      const r = recipe(m.r);
      if (!r) continue;
      const u = use[m.r], n = u.cook[m.id], cooked = n ? portions(m) + (r.yields > 1 ? u.covers[m.id].reduce((t, x) => t + portions(x), 0) : 0) : 0;
      const serve = r.yields > 1 ? cooked : n;
      const id = m.r + (planned && n ? `|${n.toFixed(2)}|${serve.toFixed(2)}` : '|');
      if (!n && [...cards.keys()].some(x => x.startsWith(m.r + '|'))) continue;   // leftovers are cooked from a card that's already there
      if (!cards.has(id)) cards.set(id, { r, n: planned && n ? n : 1, serve: planned && n ? serve : 1, when: [] });
      cards.get(id).when.push(dateOf(k, m) + (n ? '' : ' (already cooked)'));
    }
  }
  const all = [...cards.values()], full = all.filter(c => hasSteps(c.r));
  const when = l => l.length > 3 ? `Cook: ${l.length} times, starting ${l[0]}` : 'Cook: ' + l.join(', ');
  return `<section class="pg book"><h1>Recipes, ${weeks.length > 1 ? `${nice(weeks[0])} – ${nice(addDays(weeks.at(-1), 6))}` : weekName(weeks[0])}</h1>${full.map(c => paperCard(c.r, c.n, c.serve, when(c.when))).join('')}${paperSimple([...new Set(all.filter(c => !hasSteps(c.r)).map(c => c.r))])}</section>`;
}
function printDialog(from) {
  const group = members().length > 1, box = (n, l, on) => `<label class="check"><input type="checkbox" name="${n}"${on ? ' checked' : ''}> ${l}</label>`;
  open('Print', `<form data-f="print"><label class="f">Weeks<select name="weeks">${[1, 2, 3, 4].map(n => `<option value="${n}">${n === 1 ? weekName(week) : `${n} weeks, ${nice(week)} – ${nice(addDays(week, 7 * n - 1))}`}</option>`).join('')}</select></label>
    <div>${box('cal', 'Weekly calendar', from !== 'list')}${box('list', 'Grocery list', true)}${box('rec', 'Recipes for these meals', from !== 'list')}${box('blank', 'Blank calendar to fill in by hand', false)}</div>
    <label class="f">Recipe amounts<select name="amounts"><option value="plan">${group ? 'What we’ll cook, with everyone’s portions' : 'What I’ll cook in this plan'}</option><option value="base">As written in the recipe</option></select></label>
    <button class="main">Print or save as PDF</button><p class="hint">To save a PDF, choose it as the printer.</p></form>`);
}
function printPages(o) {
  const weeks = Array.from({ length: o.weeks }, (_, i) => addDays(week, 7 * i)), used = weeks.filter(k => plan(k).meals.length), real = S;
  let html = '';
  onPaper = true;
  try {
    S = structuredClone(S);   // a copy, so later lists can count on the earlier shopping being done
    used.forEach((k, i) => {
      if (o.cal) html += paperWeek(k);
      if (o.list) html += paperList(k, i > 0);
      const w = plan(k);
      for (const [path, v] of ticks(w, groceries(w).filter(g => !owned(w, g) && !g.got).map(g => g.key), true)) {
        const at = path.slice(0, -1).reduce((x, p) => x[p] ||= {}, S);
        at[path.at(-1)] = v;
      }
    });
    if (o.rec && used.length) html += paperRecipes(used, o.plan);
  } finally { S = real; onPaper = false; }
  if (o.blank) html += paperBlank();
  if (!html) return toast(used.length ? 'Pick something to print' : 'Nothing is planned for these weeks yet');
  toPaper(html);
}

function viewRecipe(id) {
  const r = recipe(id), builtin = seed.recipes.some(x => x.id === id);
  open(r.title, details(r) + `<div class="acts"><button data-a="printone" data-id="${esc(id)}">Print</button><button data-a="edit" data-id="${esc(id)}">Edit</button>${builtin && S.recipes[id] ? `<button data-a="restore" data-id="${esc(id)}">Restore original</button>` : ''}<button class="danger" data-a="delrec" data-id="${esc(id)}">Remove</button></div>`);
}
let mealFor = 'all';   // whose amounts the open meal shows
function viewMeal(id) {
  const w = plan(), m = w.meals.find(x => x.id === id);
  if (!m) return close();
  const r = recipe(m.r), group = members().length > 1, who = eaters(m), p = portions(m), u = usage(w)[m.r], cook = u.cook[id], y = r?.yields || 1;
  if (!r) return open('Deleted recipe', `<button class="danger" data-a="remove" data-id="${esc(id)}">Remove from ${DAYS[m.d]}</button>`);
  const rows = members().map(x => {
    const on = who.includes(x), z = sizeOf(m, x), label = x.id === ME.user.id ? 'Me' : x.name;
    return `<div class="eater">${group ? `<label class="check"><input type="checkbox" data-a="eat" data-id="${esc(id)}" data-u="${esc(x.id)}"${on ? ' checked' : ''}>${esc(label)}</label>` : `<span>Portion</span>`}
      <input type="number" step="0.05" min="0.1" max="5" inputmode="decimal" data-a="size" data-id="${esc(id)}" data-u="${esc(x.id)}" value="${z}" aria-label="Portion size for ${esc(label)}"${on ? '' : ' disabled'}>
      <small>${on && r.cal != null ? `${Math.round(r.cal * z)} cal, ${Math.round((r.protein || 0) * z)} g protein` : ''}</small></div>`;
  }).join('');
  const one = y === 1 && !m.made && who.length > 1 ? who.find(x => x.id === mealFor) : null;
  const factor = y === 1 ? (one ? sizeOf(m, one) : p) : cook || 0;
  const heading = m.made || !cook ? 'Ingredients (recipe as written)' : one ? `Ingredients for ${one.id === ME.user.id ? 'me' : one.name}` : y === 1 ? (p === 1 ? 'Ingredients' : `Ingredients for ${mix(p)} portions`) : cook === 1 ? 'Ingredients for one batch' : `Ingredients for ${mix(cook)} batches`;
  const shares = who.map(x => ({ x, part: sizeOf(m, x) / (y === 1 ? p : (cook || 1) * y) })), rest = 1 - shares.reduce((t, s) => t + s.part, 0);
  const canSplit = cook && (who.length > 1 || y > 1) && r.slots.some(s => s === 'dinner' || s === 'lunch');
  open(r.title, `<h3>Portions</h3>${rows}<div class="eater"><span>Guests</span><input type="number" step="0.5" min="0" max="20" inputmode="decimal" data-a="plus" data-id="${esc(id)}" value="${m.plus || 0}" aria-label="Guest portions"><small>extra portions</small></div>`
    + (y > 1 ? `<label class="check"><input type="checkbox" data-a="made" data-id="${esc(id)}"${m.made ? ' checked' : ''}> Already made (freezer or an earlier week)</label>` : '')
    + `<button class="danger" data-a="remove" data-id="${esc(id)}">Remove from ${DAYS[m.d]}</button>`
    + (canSplit ? `<h3>Split it with your scale</h3><p>Weigh the cooked food without the pot${r.per?.length ? ', before adding anything it’s served with' : ''}.</p><label class="f">Cooked weight in grams<input id="pot" inputmode="numeric" placeholder="1200"></label><ul id="split" data-s="${esc(JSON.stringify([...shares.map(s => [s.x.id === ME.user.id ? 'Me' : s.x.name, s.part]), ...(rest > .03 ? [[y > 1 && !m.plus ? 'Save for later' : m.plus && y === 1 ? 'Guests' : 'Everything else', rest]] : [])]))}"></ul>` : '')
    + (u.tag[id] === 'Leftovers' ? `<p class="note">This uses leftovers from an earlier meal, so there’s nothing to cook.</p>` : u.tag[id] === 'From the freezer' ? '<p class="note">This uses portions you froze. Move them to the fridge the day before.</p>' : '')
    + (m.fresh || ['Leftovers', 'From the freezer'].includes(u.tag[id]) ? `<label class="check"><input type="checkbox" data-a="fresh" data-id="${esc(id)}"${m.fresh ? ' checked' : ''}> I don’t have these leftovers, cook it fresh</label>` : '')
    + (y === 1 && who.length > 1 ? `<div class="chips" role="group" aria-label="Show amounts for">${[['all', 'Everyone'], ...who.map(x => [x.id, x.id === ME.user.id ? 'Me' : x.name])].map(([v, l]) => `<button data-a="amounts" data-id="${esc(id)}" data-v="${esc(v)}" aria-pressed="${v === (one ? one.id : 'all')}">${esc(l)}</button>`).join('')}</div>` : '')
    + (m.made || !cook ? details(r, 1, 1, heading) : details(r, factor, y === 1 ? factor : p, heading)));
  drawSplit();
}
function drawSplit() {
  const el = $('#split');
  if (!el) return;
  const g = num($('#pot').value);
  el.innerHTML = JSON.parse(el.dataset.s).map(([n, part]) => `<li>${esc(n)}: <b>${g ? Math.round(g * part).toLocaleString() + ' g' : Math.round(part * 100) + '%'}</b></li>`).join('');
}
function fillDialog() {
  open('Fill week', whoBoxes(members().map(m => m.id), 'Fill for') + `<p>Replaces ${members().length > 1 ? 'their' : 'the'} meals for ${nice(week)} – ${nice(addDays(week, 6))}. Extras stay.</p><div class="acts">${seed.presets.map((p, i) => `<button data-a="preset" data-v="${i}">${esc(p.name)}</button>`).join('')}<button data-a="copyweek">Copy last week</button></div>
    <h3>Daily extras</h3><p>Adds the step-down extras to every day.</p><div class="acts"><button data-a="extras" data-v="xyog xpb xrice">Yogurt, peanut butter, rice (+300)</button><button data-a="extras" data-v="xyog xpb">Yogurt, peanut butter (+200)</button><button data-a="extras" data-v="xyog">Yogurt (+100)</button><button data-a="extras" data-v="">No extras</button></div>
    <h3>Start over</h3><div class="acts"><button class="danger" data-a="clear">Clear these meals</button></div>`);
}
const suggest = cal => Math.round(cal / 100) / 20;
function settingsDialog() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const how = standalone ? 'You’re using the installed app.' : !isSecureContext ? 'Open this app through its https address to install it. The setup guide shows how.'
    : installEvent ? '<button class="main" data-a="install">Install on this device</button>' : 'iPhone: tap Share in Safari, then Add to Home Screen. Android: open the Chrome menu, then Install app or Add to Home screen.';
  open('Account', `<form data-f="me"><label class="f">Your name<input name="name" maxlength="30" required value="${esc(ME.user.name)}"></label>
    <div class="grid" style="margin-top:10px"><label class="f">Calories a day<input name="cal" inputmode="numeric" value="${target('cal')}"></label><label class="f">Usual portion size<input name="size" type="number" step="0.05" min="0.1" max="5" inputmode="decimal" value="${ME.user.size}"></label></div>
    <p style="margin:10px 0">A portion of 1 is the recipe as written, and those add up to about 2,000 calories a day. <span id="fit"></span></p>
    <div class="acts"><button class="main">Save</button><button type="button" data-a="fit">Match portion to calories</button></div></form>
    <h3>Phone app</h3><p>${how}</p>
    <h3>Notifications</h3><div id="push"></div>
    ${VERSION ? `<h3>Version ${esc(VERSION)}</h3><div class="acts"><button data-a="updates">What’s new</button></div>` : ''}
    <h3>Your data</h3><div class="acts"><button data-a="exportrec">Export this group’s added recipes</button><button data-a="backup">Download this group’s backup</button></div>
    <details><summary>Change password</summary><form data-f="password"><label class="f">Current password<input name="old" type="password" autocomplete="current-password" required></label><label class="f" style="margin-top:8px">New password<input name="new" type="password" autocomplete="new-password" minlength="8" required></label><p style="margin-top:8px"><button>Change password</button></p></form></details>
    ${ME.user.admin && ME.users.length > 1 ? `<details><summary>Everyone’s accounts</summary>${ME.users.filter(u => u.id !== ME.user.id).map(u => `<div class="person"><span>${esc(u.name)} <small>(${esc(u.username)})</small></span><button data-a="resetpw" data-id="${esc(u.id)}" data-n="${esc(u.name)}">Reset password</button><button class="danger" data-a="deluser" data-id="${esc(u.id)}" data-n="${esc(u.name)}">Delete</button></div>`).join('')}</details>` : ''}
    <p><button class="danger" data-a="logout">Sign out</button></p>`);
  drawPush();
}
function groupsDialog() {
  const g = group(), owner = g.owner === ME.user.id;
  open('Groups', `${ME.groups.length > 1 ? `<div class="chips" role="group" aria-label="Switch group">${ME.groups.map(x => `<button data-a="switch" data-id="${esc(x.id)}" aria-pressed="${x.id === g.id}">${esc(x.name)}</button>`).join('')}</div>` : ''}
    <p>Everyone in a group shares its calendar, recipes and grocery list.</p>
    <h3>${esc(g.name)}</h3>${g.members.map(m => `<div class="person"><span>${esc(m.name)}${m.id === g.owner ? ' <small>(owner)</small>' : ''} <small>portion ${m.size}</small></span>${owner && m.id !== ME.user.id ? `<button class="danger" data-a="kick" data-id="${esc(m.id)}" data-n="${esc(m.name)}">Remove</button>` : ''}</div>`).join('')}
    <div class="acts"><button class="main" data-a="invite">Invite someone</button>${g.members.length > 1 ? '<button class="danger" data-a="leave">Leave group</button>' : ''}</div><div id="inv"></div>
    <details><summary>Rename group</summary><form class="addrow" data-f="rename"><input name="name" maxlength="40" required aria-label="Group name" value="${esc(g.name)}"><button>Save</button></form></details>
    <details><summary>Start another group</summary><form data-f="newgroup"><label class="f">Name<input name="name" maxlength="40" required placeholder="Home"></label><label class="check"><input type="checkbox" name="copy" checked> Copy recipes and staples from ${esc(g.name)}</label><button>Create group</button></form></details>
    <details><summary>Join with an invite code</summary><form class="addrow" data-f="usecode"><input name="code" required aria-label="Invite code" autocapitalize="characters" autocomplete="off"><button>Join</button></form></details>`);
}

/* ---------- signing in ---------- */
const PW = (label, auto, min = '') => `<label class="f">${label}<input name="password" type="password" autocomplete="${auto}" required ${min}></label>`;
const newAccount = `<label class="f">Your name<input name="name" maxlength="30" required autocomplete="given-name"></label><label class="f">User name<input name="username" required autocapitalize="none" autocomplete="username" spellcheck="false" maxlength="31"></label>${PW('Password (8 or more characters)', 'new-password', 'minlength="8"')}<label class="f">Calories a day (optional)<input name="cal" inputmode="numeric" placeholder="2000"></label><p class="hint">This sets your usual portion size. You can change it later.</p>`;
function gate(mode, err = '', info = {}) {
  ME = null; S = null; close();
  document.body.classList.add('out');
  const code = new URLSearchParams(location.hash.slice(1)).get('join') || '';
  const body = mode === 'setup' ? ['Set up your meal planner', `<p>This first account is the admin.</p>${newAccount}<button class="main">Create account</button>`]
    : mode === 'join' ? [info.group ? `Join ${info.group}` : 'Join with an invite', `<label class="f"${info.group ? ' hidden' : ''}>Invite code<input name="code" required autocapitalize="characters" autocomplete="off" value="${esc(info.code || code)}"></label>${newAccount}<button class="main">Create account and join</button><button type="button" class="ghost" data-a="gate" data-v="login">I already have an account</button>`]
      : ['Sign in', `<label class="f">User name<input name="username" required autocapitalize="none" autocomplete="username" spellcheck="false"></label>${PW('Password', 'current-password')}<button class="main">Sign in</button><button type="button" class="ghost" data-a="gate" data-v="join">I have an invite</button><p class="hint">Forgot your password? Ask the person who runs this app to reset it.</p>`];
  $('#main').innerHTML = `<form class="gate" data-f="${mode}"><h2>${esc(body[0])}</h2><p class="err" role="alert">${esc(err)}</p>${body[1]}</form>`;
}
const signedOut = () => gate('login', waiting() ? 'Sign in again to sync the changes on this device.' : '');
async function forget() {
  dirty = {}; ['mp-dirty2', 'mp-group'].forEach(k => localStorage.removeItem(k));
  if (window.caches) try { const c = await caches.open('meals-v3'); for (const r of await c.keys()) if (new URL(r.url).pathname.startsWith('/api/')) await c.delete(r); } catch { /* nothing saved */ }
}
async function enter(o) {
  if (o.user.id !== store.get('mp-user', o.user.id)) await forget();
  store.set('mp-user', o.user.id);
  setMe(o); await loadGroup();
  if (/^#join/.test(location.hash)) history.replaceState(null, '', '#' + tab);
  const at = location.hash;
  render(); flush(); keepPush(); go(at);
}
async function acceptInvite(code) {
  const o = await api('POST', '/api/join', { code });
  gid = o.joined; viewer = '';
  await enter(o);
  toast(`You joined ${group().name}`);
}
async function begin() {
  seed ||= await (await fetch('/seed.json')).json();
  const code = new URLSearchParams(location.hash.slice(1)).get('join');
  let me;
  try { me = await api('GET', '/api/me'); }
  catch (e) {
    if (e.code !== 401) throw e;
    if (!code) return gate('login');
    try { const i = await api('POST', '/api/invite', { code }); return gate('join', '', { ...i, code }); } catch (x) { return gate('join', x.message); }
  }
  if (me.setup) return gate('setup');
  await enter(me);
  if (code) try {
    const i = await api('POST', '/api/invite', { code });
    if (confirm(`Join ${i.group}?`)) await acceptInvite(code);
  } catch (e) { toast(e.message); }
}

/* ---------- reading recipes from links, files and text ---------- */
const FRAC = { '½': .5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': .25, '¾': .75, '⅛': .125, '⅜': .375, '⅝': .625, '⅞': .875, '⅕': .2, '⅖': .4, '⅗': .6, '⅘': .8, '⅙': 1 / 6, '⅚': 5 / 6 };
const UNITS = { g: 'g', gram: 'g', kg: 'kg', oz: 'oz', ounce: 'oz', lb: 'lb', pound: 'lb', cup: 'cup', c: 'cup', tbsp: 'tbsp', tablespoon: 'tbsp', tsp: 'tsp', teaspoon: 'tsp', ml: 'ml', l: 'l', liter: 'l', litre: 'l', can: 'can', tin: 'can', jar: 'jar', package: 'pack', pack: 'pack', packet: 'pack', block: 'block', bag: 'bag', box: 'box', bunch: 'bunch', carton: 'carton', container: 'tub', tub: 'tub', head: 'head', clove: 'ct', rib: 'ct', stalk: 'ct', slice: 'ct', piece: 'ct', sprig: 'ct' };
const GRAMS = { g: 1, kg: 1000, oz: 28.35, lb: 453.6 };
const VAGUE = /^(?:small|medium|med|large|extra-large|big|ripe|fresh|freshly|heaping|scant|packed|pinch(?:es)? of|dash(?:es)? of|pinch|dash|handful of|splash of|squeeze of|about|of|a|an)\s+/i;
const one = w => w.length > 3 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : /oes$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) && w.length > 2 ? w.slice(0, -1) : w;
function toNum(t) {
  t = t.replace(/([\d.]*)\s*([½⅓⅔¼¾⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])/g, (_, a, f) => ' ' + ((+a || 0) + FRAC[f])).trim();
  const last = t.split(/\s*(?:–|—|-|\bto\b)\s*/).pop();
  return last.split(/\s+/).reduce((sum, p) => { const [a, b] = p.split('/').map(Number); return sum + (b ? a / b : a || 0); }, 0);
}
function parseLine(raw) {
  let t = raw.replace(/⁄/g, '/').replace(/^[\s•*▢☐·-]+/, '').replace(/\s+/g, ' ').trim();
  const paren = t.match(/\(([^)]*)\)/)?.[1] || '';
  const inner = [...(paren + ' ' + (t.match(/^\d+\s*[x×]\s*([\d.]+\s*(?:g|kg|oz|lb)\b)/i)?.[1] || '')).matchAll(/([\d.]+)[\s-]*(g|grams?|kg|oz|ounces?|lbs?|pounds?)\b/gi)].map(m => ({ q: +m[1], u: UNITS[one(m[2].toLowerCase())] })).filter(m => m.u);
  const weight = inner.find(m => m.u === 'g' || m.u === 'kg') || inner[0];
  const times = /^\d+\s*[x×]/i.test(t);
  t = t.replace(/^(\d+)\s*[x×]\s*[\d.]+\s*(?:g|kg|oz|lb)\b/i, '$1').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const m = t.match(/^((?:\d+(?:[./]\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])(?:\s*(?:–|—|-|to|\s)?\s*(?:\d+(?:[./]\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]))*)\s*/);
  let qty = m ? toNum(m[1]) : 0, unit = '';
  if (m) t = t.slice(m[0].length);
  while (VAGUE.test(t)) t = t.replace(VAGUE, '');
  const u = t.match(/^([a-z]+)\.?(?:\s+|$)/i), known = u && UNITS[u[1] === 'T' ? 'tbsp' : one(u[1].toLowerCase())];
  if (known && qty) { unit = known; t = t.slice(u[0].length); }
  while (VAGUE.test(t)) t = t.replace(VAGUE, '');
  let grams = weight ? weight.q * GRAMS[weight.u] : 0;
  if (grams && qty > 1 && (times || /\beach\b/i.test(raw) || /^\d+\s*\(/.test(raw.trim()) || ['can', 'jar', 'pack', 'block', 'bag', 'box'].includes(unit)) && !/total|drained/i.test(paren)) grams *= qty;
  if (GRAMS[unit]) grams = qty * GRAMS[unit];
  const name = t.split(/,|;|\s[–—-]\s|\bor\b|\bplus\b/)[0].replace(/\b(?:to taste|optional|for serving|for garnish|divided)\b.*$/i, '').trim();
  return { raw, qty, unit, grams, name: name || raw.trim() };
}
const TAIL = /\s+(?:drained|rinsed|chopped|sliced|diced|minced|grated|shredded|crumbled|cubed|cooked|leaves|juice|zest|crumbles|packed|softened|melted|beaten|peeled|and|thinly|finely|roughly|into.*|in chunks|for .*)$/;
// Words that don't change what you'd buy. Anything else in front ("red" lentils) means a different item.
const SAME = new Set('dry dried uncooked fresh organic raw canned cooked plain nonfat non-fat fat-free low-fat lowfat reduced-fat low-sodium reduced-sodium no-salt-added unsalted natural small medium large ripe baby extra extra-firm firm super whole shredded grated chopped sliced diced minced crumbled frozen shelled good quality of part-skim creamy crunchy smooth ground freshly liquid pure'.split(' '));
const sameThing = (n, al) => n === al || (n.endsWith(' ' + al) && n.slice(0, -al.length - 1).split(' ').every(w => SAME.has(w)));
function matchItem(name) {
  let n = name.toLowerCase().replace(/[^a-z\s-]/g, ' ').split(/\s+/).filter(Boolean).map(one).join(' ');
  for (;;) {
    let best = null, len = 0;
    for (const [k, it] of Object.entries(items())) for (const al of [...(it.alias || []), it.name.toLowerCase().split(/\s+/).map(one).join(' ')])
      if (al.length > len && sameThing(n, al)) { best = k; len = al.length; }
    if (best || !TAIL.test(n)) return best;
    n = n.replace(TAIL, '');
  }
}
function guessAisle(n) {
  return /frozen/i.test(n) ? 'Frozen' : /milk|cheese|butter|cream|paneer|halloumi|tempeh|seitan/i.test(n) && !/coconut|nut butter/i.test(n) ? 'Dairy, eggs and tofu'
    : /bread|bagel|pita|roll|wrap/i.test(n) ? 'Bakery' : /powder|spice|dried|seasoning|oil|vinegar|extract|syrup|seed/i.test(n) ? 'Staples'
      : /canned|beans?$|pasta|noodle|quinoa|sauce|paste|coconut milk|sugar|nuts?$|broth|stock/i.test(n) ? 'Pantry'
        : /tomato|potato|zucchini|cauliflower|cabbage|cilantro|parsley|basil|mint|dill|eggplant|cucumber|corn|pea|asparagus|leek|shallot|jalape|radish|beet|mango|peach|pear|melon|herb|squash|bean sprout|chard|arugula/i.test(n) ? 'Produce' : 'Pantry';
}
function lineToRow(raw) {
  const p = parseLine(raw), key = matchItem(p.name), it = key && items()[key];
  if (!it) return { name: p.name, qty: p.grams && GRAMS[p.unit] ? Math.round(p.grams) : p.qty || '', unit: GRAMS[p.unit] ? 'g' : p.unit || (p.qty ? 'ct' : ''), aisle: guessAisle(p.name), per: false };
  const row = { name: it.name, qty: '', unit: it.unit, aisle: it.aisle, per: false };
  if (it.staple) return row;
  const vol = { cup: 1, tbsp: 1 / 16, tsp: 1 / 48 }[p.unit];
  if (it.pack && p.unit === it.word) row.qty = p.qty * it.pack;
  else if (it.unit === 'g' && p.grams) row.qty = Math.round(p.grams);
  else if (it.unit === 'g' && vol && it.cup) row.qty = Math.round(p.qty * vol * it.cup);
  else if (it.unit === 'ct' && (!p.unit || p.unit === 'ct')) row.qty = p.qty || 1;
  else if (it.unit === 'ct' && /juice|zest/i.test(raw)) row.qty = 1;
  else if (p.qty) { row.qty = p.qty; row.unit = p.unit || 'ct'; }
  if (key === 'dryrice' && row.unit === 'g' && row.qty && /\b(cooked|leftover|microwave)\b/i.test(raw)) row.qty = Math.round((vol ? p.qty * vol * 160 : row.qty) / COOKED);
  return row;
}
const plain = h => { const d = new DOMParser().parseFromString(String(h ?? '').replace(/<(?:br|\/p|\/li)[^>]*>/gi, '\n'), 'text/html'); return d.body.textContent.replace(/[^\S\n]+/g, ' ').trim(); };
const blank = () => ({ title: '', slots: ['dinner'], time: '', yields: 1, cal: null, protein: null, sodium: null, lines: [], steps: [], notes: [], rows: [] });
function findRecipes(o, out = []) {
  if (Array.isArray(o)) o.forEach(x => findRecipes(x, out));
  else if (o && typeof o === 'object') {
    if ([].concat(o['@type'] || []).includes('Recipe') || (o.recipeIngredient && o.name)) out.push(o);
    else ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item'].forEach(k => o[k] && findRecipes(o[k], out));
  }
  return out;
}
function fromLD(o, url) {
  const r = blank(), first = v => Array.isArray(v) ? v[0] : v, n = o.nutrition || {};
  const steps = x => typeof x === 'string' ? plain(x).split('\n') : Array.isArray(x) ? x.flatMap(steps) : x?.itemListElement ? steps(x.itemListElement) : x?.text || x?.name ? [plain(x.text || x.name)] : [];
  const val = (v, milli) => { const m = String(v ?? '').replace(/,/g, '').match(/([\d.]+)\s*(m?g)?/); return m ? Math.round(+m[1] * (milli && m[2] === 'g' ? 1000 : 1)) : null; };
  const t = String(first(o.totalTime) || '').match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/);
  const mins = t ? (+t[1] || 0) * 1440 + (+t[2] || 0) * 60 + (+t[3] || 0) : 0;
  r.title = plain(first(o.name)); r.lines = [].concat(o.recipeIngredient || o.ingredients || []).map(plain).filter(Boolean);
  r.steps = steps(o.recipeInstructions || []).map(s => s.trim()).filter(Boolean);
  r.yields = Math.min(50, Math.max(1, parseInt(String([].concat(o.recipeYield || 1).find(y => /\d/.test(y)) || 1).match(/\d+/)?.[0] || 1)));
  r.time = mins ? (mins >= 60 ? `${Math.floor(mins / 60)} hr ` : '') + (mins % 60 ? `${mins % 60} min` : '') : ''; r.time = r.time.trim();
  r.cal = val(n.calories); r.protein = val(n.proteinContent); r.sodium = val(n.sodiumContent, true);
  const c = [].concat(o.recipeCategory || []).join(' ').toLowerCase();
  r.slots = /breakfast|brunch/.test(c) ? ['breakfast'] : /dessert|cookie|cake/.test(c) ? ['sweet'] : /snack|appetizer/.test(c) ? ['snack'] : ['dinner', 'lunch'];
  const link = url || first(o.url) || '';
  if (http(link)) r.source = { url: link, name: r.title, text: 'Original recipe at ' + new URL(link).hostname.replace(/^www\./, '') };
  return r;
}
function fromText(text) {
  const r = blank(); let part = 'head', any = false;
  for (const l of text.split(/\r?\n/).map(x => x.trim()).filter(Boolean)) {
    const h = l.toLowerCase().replace(/[#*:_]/g, '').trim();
    if (/^(ingredients|what you need)$/.test(h)) { part = 'ing'; any = true; continue; }
    if (/^(steps|instructions|directions|method|preparation)$/.test(h)) { part = 'steps'; any = true; continue; }
    if (/^(notes?|nutrition.*)$/.test(h)) { part = 'notes'; continue; }
    const y = l.match(/(?:serves|servings|makes|yield)\D{0,4}(\d+)/i) || (part === 'head' && l.match(/(\d+)\s*servings/i)), c = l.match(/(\d[\d,]*)\s*(?:k?cal\b|calories)|calories\D{0,3}(\d[\d,]*)/i), p = l.match(/([\d.]+)\s*g\s*(?:of\s*)?protein|protein\D{0,3}([\d.]+)/i), s = l.match(/([\d,]+)\s*mg\s*(?:of\s*)?sodium|sodium\D{0,3}([\d,]+)/i), t = l.match(/((?:\d+\s*(?:hours?|hrs?)\s*)?\d+\s*min\w*)/i);
    const v = m => Math.round(+(m[1] || m[2]).replace(/,/g, ''));
    if (part === 'head' || part === 'notes') { if (y) r.yields = Math.max(1, +y[1]); if (c) r.cal = v(c); if (p) r.protein = v(p); if (s) r.sodium = v(s); if (t && part === 'head' && !r.time) r.time = t[1]; }
    if (part === 'head' && !r.title) r.title = l.replace(/^#+\s*/, '');
    else if (part === 'ing') r.lines.push(l.replace(/^[-•*▢☐]\s*/, ''));
    else if (part === 'steps') r.steps.push(l.replace(/^(?:step\s*)?\d+[.):]\s*/i, '').replace(/^[-•*]\s*/, ''));
    else if (part === 'notes' && !(c || p || s)) r.notes.push(l);
    else if (part === 'head' && r.title && !any && /^[\d½⅓⅔¼¾⅛]/.test(l) && !(y || c || p || t)) r.lines.push(l);
  }
  return r;
}
// Recipes in this app's own format come in complete, with their grocery items.
const change1 = (path, value) => change([path, value]);
function isOwn(o) { return Array.isArray(o?.recipes) && o.recipes.length > 0 && o.recipes.every(r => r && r.title && Array.isArray(r.batch)); }
function importOwn(o) {
  const have = items(); let n = 0;
  const key = k => String(k).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80);
  for (const [k, it] of Object.entries(o.items || {})) if (it?.name && !have[key(k)])
    change1(['items', key(k)], { ...it, name: String(it.name), aisle: AISLES.includes(it.aisle) ? it.aisle : 'Other', unit: String(it.unit || ''), pack: it.pack > 0 && it.word ? +it.pack : undefined });
  const ing = l => (Array.isArray(l) ? l : []).filter(Array.isArray).map(([k, q, u]) => u ? [key(k), num(q) || 0, String(u)] : [key(k), num(q) || 0]);
  const text = l => (Array.isArray(l) ? l : []).map(String);
  for (const r of o.recipes) {
    const id = r.id ? key(r.id) : newId('r-'), slots = (Array.isArray(r.slots) ? r.slots : []).filter(s => SLOTS.some(x => x[0] === s));
    change1(['recipes', id], { id, title: String(r.title), name: String(r.name || r.title), slots: slots.length ? slots : ['dinner'], time: String(r.time || ''), yields: Math.max(1, Math.round(num(r.yields) || 1)), cal: num(r.cal), protein: num(r.protein), sodium: num(r.sodium), batch: ing(r.batch), per: ing(r.per), lines: text(r.lines), steps: text(r.steps), notes: text(r.notes), ...(http(r.source?.url) ? { source: r.source } : {}) });
    n++;
  }
  return n;
}
function importDialog(err = '') {
  open('Add recipes', `${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}
    <form data-f="link"><label class="f">From a recipe website<input name="url" type="url" inputmode="url" placeholder="https://" required></label><p style="margin-top:8px"><button class="main">Get recipe</button></p></form>
    <h3>From files</h3><p>Upload .json or .txt files, one or many at once.</p><input type="file" id="files" multiple accept=".json,.txt,.md,application/json,text/plain" aria-label="Recipe files">
    <form data-f="paste"><label class="f">Or paste a recipe<textarea name="text" rows="6" placeholder="Title&#10;Serves 2&#10;Ingredients&#10;1 can black beans&#10;Steps&#10;1. Heat the beans." required></textarea></label><p style="margin-top:8px"><button>Read recipe</button></p></form>
    <h3>From scratch</h3><button data-a="new">Fill in a form</button>`);
}
function review(list) {
  queue = list;
  if (!queue.length) return importDialog('No recipe found there. Try pasting the text instead.');
  const r = queue.shift();
  if (!r.rows.length) r.rows = r.lines.filter(l => !/:$/.test(l)).map(lineToRow);
  edit(r);
}
async function readFiles(files) {
  const drafts = [], bad = []; let added = 0;
  for (const f of files) {
    try {
      const text = await f.text();
      if (/^\s*[[{]/.test(text)) {
        const o = JSON.parse(text);
        if (isOwn(o)) added += importOwn(o);
        else { const found = findRecipes(o); if (found.length) drafts.push(...found.map(x => fromLD(x))); else bad.push(f.name); }
      } else { const r = fromText(text); if (r.lines.length) drafts.push(r); else bad.push(f.name); }
    } catch { bad.push(f.name); }
  }
  render();
  if (added) toast(`${added} ${plural('recipe', added)} added`);
  if (drafts.length) { if (bad.length) toast('Couldn’t read ' + bad.join(', ')); review(drafts); }
  else if (bad.length) importDialog('Couldn’t find a recipe in ' + bad.join(', '));
  else close();
}

/* ---------- recipe form ---------- */
const MEAT = /\b(chicken|beef|pork|bacon|ham|turkey|sausage|salmon|tuna|shrimp|fish|anchov\w*|gelatin|lamb|prosciutto|pepperoni|lard|worcestershire|oyster sauce)\b/i;
function edit(r) {
  draft = structuredClone(r);
  const v = x => esc(x ?? ''), warn = draft.lines.join(' ').match(MEAT);
  open(draft.id ? 'Edit recipe' : queue.length ? `Check recipe (${queue.length} more)` : 'Check recipe', `<form data-f="recipe">
    ${warn ? `<p class="note">Vegetarian check: this mentions ${esc(warn[0].toLowerCase())}.</p>` : ''}
    <label class="f">Name<input name="title" required maxlength="120" value="${v(draft.title)}"></label>
    <fieldset style="border:0;padding:0;margin:14px 0"><legend class="f">Use it for</legend><div class="types">${SLOTS.map(([k, l]) => `<label class="check"><input type="checkbox" name="slot" value="${k}"${draft.slots.includes(k) ? ' checked' : ''}>${l}</label>`).join('')}</div></fieldset>
    <div class="grid"><label class="f">Servings it makes<input name="yields" inputmode="numeric" value="${v(draft.yields)}"></label><label class="f">Time<input name="time" value="${v(draft.time)}" placeholder="20 min"></label></div>
    <div class="grid" style="margin-top:10px"><label class="f">Calories each<input name="cal" inputmode="decimal" value="${v(draft.cal)}"></label><label class="f">Protein (g)<input name="protein" inputmode="decimal" value="${v(draft.protein)}"></label><label class="f">Sodium (mg)<input name="sodium" inputmode="decimal" value="${v(draft.sodium)}"></label></div>
    <label class="f" style="margin-top:14px">Ingredients, one per line<textarea name="lines" rows="7">${v(draft.lines.join('\n'))}</textarea></label>
    <p style="margin-top:8px"><button type="button" data-a="match">Update shopping amounts from this list</button></p>
    <h3 style="margin-top:18px">Shopping amounts</h3><p>These go on the grocery list. Check any that look off.</p><div id="rows"></div>
    <p style="margin-top:8px"><button type="button" data-a="addrow">Add ingredient</button></p>
    <label class="f" style="margin-top:14px">Steps, one per line<textarea name="steps" rows="7">${v(draft.steps.join('\n'))}</textarea></label>
    <p class="err" id="ferr" role="alert"></p><p style="margin-top:14px" class="acts"><button class="main">Save recipe</button>${queue.length ? '<button type="button" data-a="skip">Skip this one</button>' : ''}</p>
    <datalist id="known">${Object.values(items()).map(i => `<option value="${esc(i.name)}">`).join('')}</datalist></form>`);
  drawRows();
}
const byName = n => Object.entries(items()).find(([, i]) => i.name.toLowerCase() === n.trim().toLowerCase());
function drawRows() {
  $('#rows').innerHTML = draft.rows.map((r, i) => {
    const known = byName(r.name || ''), staple = known ? known[1].staple : r.aisle === 'Staples';
    return `<div class="row" data-i="${i}"><input list="known" data-k="name" value="${esc(r.name)}" placeholder="Ingredient" aria-label="Ingredient ${i + 1}"><input data-k="qty" inputmode="decimal" value="${esc(r.qty)}" placeholder="Amount" aria-label="Amount"${staple ? ' disabled' : ''}><input data-k="unit" value="${esc(r.unit)}" placeholder="Unit" aria-label="Unit"${staple ? ' disabled' : ''}>
      <div class="wide">${known ? `<span>${esc(known[1].aisle)}</span>` : `<select data-k="aisle" aria-label="Aisle">${AISLES.map(a => `<option${a === r.aisle ? ' selected' : ''}>${a}</option>`).join('')}</select>`}<label class="check" style="margin-right:auto"><input type="checkbox" data-k="per"${r.per ? ' checked' : ''}> Amount is per serving</label><button type="button" class="danger" data-a="delrow" aria-label="Remove ${esc(r.name)}">Remove</button></div></div>`;
  }).join('') || `<p class="empty">No ingredients yet.</p>`;
}
function editExisting(id) {
  const r = recipe(id), it = items();
  const rows = (l, per) => (l || []).map(([k, q, u]) => ({ name: it[k]?.name || k, qty: q || '', unit: u || it[k]?.unit || '', aisle: it[k]?.aisle || 'Other', per }));
  queue = [];
  edit({ ...blank(), ...structuredClone(r), rows: [...rows(r.batch), ...rows(r.per, true)] });
}
function saveRecipe(form) {
  const f = new FormData(form), lines = n => f.get(n).split('\n').map(x => x.trim()).filter(Boolean), slots = f.getAll('slot');
  if (!slots.length) { $('#ferr').textContent = 'Pick at least one meal to use it for.'; return; }
  const batch = [], per = [];
  for (const r of draft.rows) {
    const name = (r.name || '').trim();
    if (!name) continue;
    let hit = byName(name);
    if (!hit) {
      const key = ('c-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 60), staple = r.aisle === 'Staples';
      const it = { name, aisle: r.aisle || 'Other', unit: staple ? '' : (r.unit || 'ct').trim(), ...(staple ? { staple: true } : {}) };
      const k = !items()[key] && key.length > 2 ? key : newId('c-');
      change1(['items', k], it);
      hit = [k, it];
    }
    const [k, it] = hit, unit = (r.unit || '').trim(), e = [k, it.staple ? 0 : num(r.qty) || 0];
    if (!it.staple && unit && unit !== it.unit) e.push(unit);
    (r.per ? per : batch).push(e);
  }
  const id = draft.id || newId('r-'), title = f.get('title').trim();
  const name = draft.id && draft.title === title && draft.name ? draft.name : title;
  change1(['recipes', id], { id, title, name, slots, time: f.get('time').trim(), yields: Math.max(1, Math.round(num(f.get('yields')) || 1)), cal: num(f.get('cal')), protein: num(f.get('protein')), sodium: num(f.get('sodium')), batch, per, lines: lines('lines'), steps: lines('steps'), notes: draft.notes || [], ...(draft.source ? { source: draft.source } : {}) });
  render();
  toast('Recipe saved');
  if (queue.length) review(queue); else close();
}

/* ---------- actions ---------- */
function download(name, data) {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* only available over https */ }
  const t = document.createElement('textarea');
  t.value = text; ($('#dlg').open ? $('#dlg') : document.body).append(t); t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* not supported */ }
  t.remove();
  return ok;
}
async function copyList() {
  const w = plan(), out = [];
  const list = groceries(w).filter(g => !owned(w, g) && !g.got);
  for (const a of AISLES) {
    const l = list.filter(g => (AISLES.includes(g.it.aisle) ? g.it.aisle : 'Other') === a);
    if (l.length) out.push(a, ...l.map(g => { const b = amount(g).buy; return '- ' + g.it.name + (b ? ': ' + b : ''); }), '');
  }
  const mine = w.custom.filter(c => !c.bought);
  if (mine.length) out.push('Added by hand', ...mine.map(c => '- ' + c.name));
  const text = out.join('\n').trim();
  toast(await copyText(text) ? 'List copied' : 'Copying isn’t available here. Try Print instead.');
}
// Takes the chosen people out of this week's meals, then adds the new ones for them.
function refill(ids, inPart, fresh) {
  if (!ids.length) return toast('Pick at least one person');
  const all = ids.length === members().length, w = plan(), list = [];
  for (const m of w.meals.filter(inPart)) {
    const rest = eaters(m).map(x => x.id).filter(x => !ids.includes(x));
    if (all || (!rest.length && !m.plus)) list.push([ref('meals', m.id), null]);
    else if (rest.length < eaters(m).length) list.push([ref('meals', m.id), { ...bare(m), who: rest }]);
  }
  const t = Date.now();
  fresh.forEach((m, i) => list.push([ref('meals', newId('m')), { ...m, o: t + i, ...(m.who || !all ? { who: m.who || ids } : {}) }]));
  if (all && fresh.length && fresh[0].s !== 'extra') { Object.keys(w.have).forEach(k => { if (w.have[k] === true) list.push([ref('have', k), null]); }); Object.keys(w.bought).forEach(k => { if (!w.bought[k].q) list.push([ref('bought', k), null]); }); }
  if (list.length) change(...list);
  render(); close();
}
const notExtra = m => m.s !== 'extra', isExtra = m => m.s === 'extra';
function setMeal(id, edit) {
  const m = bare(plan().meals.find(x => x.id === id));
  edit(m);
  change([ref('meals', id), m]); render(); viewMeal(id);
}
// Records what was bought, not just that it was, so the rest of the package counts next week.
function ticks(w, keys, on) {
  const list = groceries(w);
  return keys.flatMap(k => {
    const g = list.find(x => x.key === k), staple = items()[k].staple, p = S.pantry[k];
    if (!on) return [[ref('bought', k, w.key), null], ...(staple && p?.w === w.key ? [[['pantry', k], null]] : [])];
    if (staple) return [[ref('bought', k, w.key), ME.user.id], [['pantry', k], { w: w.key }]];
    const q = toBuy(g);
    for (const [u, n] of Object.entries(g.cart || {})) q[u] = (q[u] || 0) + n;
    return [[ref('bought', k, w.key), { by: ME.user.id, q }]];
  });
}
async function account(fn) {
  try { await fn(); } catch (e) { if (e.code === 401) signedOut(); else toast(e.message); }
}
const act = {
  tab(d) { tab = d.v; if (tab === 'today') { day = null; week = monday(); } history.replaceState(null, '', '#' + tab); render(); scrollTo(0, 0); },
  week(d) { week = +d.v ? addDays(week, +d.v) : monday(); day = week === monday() ? null : 0; render(); },
  today() { week = monday(); day = null; render(); },
  day(d) { const same = week === monday() && +d.v === (new Date().getDay() + 6) % 7; day = same ? null : +d.v; if (tab !== 'today') { tab = 'today'; history.replaceState(null, '', '#today'); scrollTo(0, 0); } render(); },
  close() { queue = []; close(); }, settings: settingsDialog, fill: fillDialog, import: () => importDialog(), copy: copyList,
  print(d) { printDialog(d.v); },
  printone(d) { toPaper(`<section class="pg book">${paperCard(recipe(d.id))}</section>`); },
  printbook() { const list = matches(kind, find); toPaper(paperBook(list, kind ? SLOTS.find(x => x[0] === kind)[1] + ' recipes' : 'Recipe book')); },
  pick(d) { pick(+d.d, d.s); },
  put(d) { const ids = chosen(); if (!ids.length) return toast('Pick at least one person'); change([ref('meals', newId('m')), { d: picking.d, s: picking.s, r: d.id, o: Date.now(), ...(whoList(ids) ? { who: ids } : {}) }]); render(); close(); },
  meal(d) { mealFor = 'all'; viewMeal(d.id); },
  amounts(d) { mealFor = d.v; const top = $('#dlg').scrollTop; viewMeal(d.id); $('#dlg').scrollTop = top; },
  viewer(d) { viewer = d.v; render(); },
  remove(d) { change([ref('meals', d.id), null]); render(); close(); },
  made(d, el) { setMeal(d.id, m => { if (el.checked) m.made = true; else delete m.made; }); },
  eat(d, el) { setMeal(d.id, m => { const ids = eaters(m).map(x => x.id).filter(x => x !== d.u); if (el.checked) ids.push(d.u); if (whoList(ids)) m.who = ids; else delete m.who; }); },
  size(d, el) { const v = num(el.value); setMeal(d.id, m => { m.size = { ...m.size }; if (v && v <= 5) m.size[d.u] = v; else delete m.size[d.u]; }); },
  plus(d, el) { const v = Math.min(20, num(el.value) || 0); setMeal(d.id, m => { if (v) m.plus = v; else delete m.plus; }); },
  preset(d) { refill(chosen(), notExtra, seed.presets[d.v].days.flatMap((day, i) => SLOTS.flatMap(([s]) => day[s].map(m => ({ d: i, s, ...m }))))); },
  copyweek() {
    const ids = chosen(), all = ids.length === members().length;
    const old = plan(addDays(week, -7)).meals.filter(notExtra).map(m => { const { id, fresh, ...x } = m, who = eaters(m).map(y => y.id).filter(y => ids.includes(y)); if (all) { if (!m.who) delete x.who; } else { x.who = who; delete x.plus; } return who.length || (all && m.plus) ? x : null; }).filter(Boolean);
    if (!old.length) return toast('Last week is empty');
    refill(ids, notExtra, old);
  },
  clear() { if (confirm('Clear these meals for this week?')) refill(chosen(), () => true, []); },
  extras(d) { refill(chosen(), isExtra, d.v ? DAYS.flatMap((_, i) => d.v.split(' ').map(r => ({ d: i, s: 'extra', r }))) : []); },
  bought(d, el) { change(...ticks(plan(), [d.k], el.checked)); render(); },
  allgot(d) {
    const w = plan(d.v || week), list = groceries(w).filter(g => !owned(w, g) && !g.got).map(g => g.key);
    if (!d.v && !confirm('Tick off everything on this list?')) return;
    change(...ticks(w, list, true), ...(d.v ? [] : w.custom.filter(c => !c.bought).map(c => [ref('custom', c.id), { name: c.name, bought: ME.user.id }])));
    render(); toast(d.v ? 'Leftovers from that week now count' : 'All ticked off');
  },
  skipweek(d) { store.set('mp-skip', [...store.get('mp-skip', []), gid + d.v].slice(-30)); render(); },
  fresh(d, el) { setMeal(d.id, m => { if (el.checked) m.fresh = true; else delete m.fresh; }); },
  have(d) {
    if (!items()[d.k].staple) return haveDialog(d.k);
    change([['pantry', d.k], true]); render(); toast('Moved to Already have');
  },
  haveall(d) { change([ref('have', d.k), true], [ref('bought', d.k), null]); render(); close(); toast('Moved to Already have'); },
  unhave(d) {
    const it = items()[d.k], w = plan();
    // Typing an amount or saying there's none beats the leftovers the app worked out.
    change(it.staple ? [['pantry', d.k], null] : [ref('have', d.k), before(week).food[d.k] ? { n: 0, u: it.unit } : null]);
    if (it.staple && w.bought[d.k]) change([ref('bought', d.k), null]);
    render(); close();
  },
  cbought(d, el) { change([ref('custom', d.k), { name: plan().custom.find(c => c.id === d.k).name, bought: el.checked ? ME.user.id : false }]); render(); },
  cdel(d) { change([ref('custom', d.k), null]); render(); },
  groups: groupsDialog, switch(d) { switchGroup(d.id); }, gate(d) { gate(d.v); },
  invite() { account(async () => {
    const o = await api('POST', `/api/groups/${gid}/invite`), link = `${location.origin}/#join=${o.code}`;
    $('#inv').innerHTML = `<p class="note">Send this link. It works once, for ${o.days} days. They need to be able to reach this address from their own device.</p><input readonly aria-label="Invite link" value="${esc(link)}"><div class="acts" style="margin-top:8px"><button data-a="copylink" data-v="${esc(link)}">Copy link</button>${navigator.share ? `<button data-a="sharelink" data-v="${esc(link)}">Share</button>` : ''}</div>`;
  }); },
  async copylink(d) { toast(await copyText(d.v) ? 'Link copied' : 'Select the link and copy it'); },
  sharelink(d) { navigator.share({ title: `Join ${group().name}`, url: d.v }).catch(() => {}); },
  kick(d) { if (confirm(`Remove ${d.n} from ${group().name}?`)) account(async () => { setMe(await api('DELETE', `/api/groups/${gid}/members/${d.id}`)); render(); groupsDialog(); }); },
  leave() { if (confirm(`Leave ${group().name}? You’ll lose access to its plan and recipes.`)) account(async () => { await flush(); setMe(await api('DELETE', `/api/groups/${gid}/members/${ME.user.id}`)); await loadGroup(); render(); close(); }); },
  resetpw(d) { const p = prompt(`New password for ${d.n} (8 or more characters)`); if (p) account(async () => { await api('PUT', '/api/users/' + d.id, { password: p }); toast('Password changed. Let them know.'); }); },
  deluser(d) { if (confirm(`Delete ${d.n}’s account? This can’t be undone.`)) account(async () => { setMe(await api('DELETE', '/api/users/' + d.id)); render(); settingsDialog(); }); },
  fit() { const f = $('#dlg form[data-f=me]').elements, c = num(f.cal.value); if (c) { f.size.value = Math.min(5, Math.max(.1, suggest(c))); $('#fit').textContent = `Set to ${f.size.value} for ${c.toLocaleString()} calories. Tap Save to keep it.`; } },
  logout() { if (waiting() && !confirm('Some changes haven’t synced and will be lost. Sign out anyway?')) return; account(async () => { await unsubscribe().catch(() => {}); await api('POST', '/api/logout'); await forget(); gate('login'); }); },
  reload() { location.reload(); },
  updates() { updatesDialog(); },
  copycmd() { navigator.clipboard.writeText('sudo ' + UPDATE).then(() => toast('Copied'), () => toast('Couldn’t copy. Select the text instead.')); },
  async pushon() {
    // Ask first: iPhones only allow the question straight from a tap.
    if (await Notification.requestPermission() !== 'granted') { toast('Notifications weren’t allowed'); drawPush(); return render(); }
    try { await subscribe(); toast('Notifications are on'); } catch (e) { toast(e instanceof ApiError ? e.message : 'Couldn’t turn on notifications. Try again.'); }
    drawPush(); render();
  },
  async pushoff() { await unsubscribe().catch(() => {}); drawPush(); toast('Notifications are off'); },
  pushno() { store.set('mp-noask', true); render(); toast('You can turn them on later under Account'); },
  async pushtest(d, el) { el.disabled = true; try { await api('POST', '/api/push/test'); toast('Sent. It should arrive in a few seconds.'); } catch (e) { toast(e.message); } el.disabled = false; },
  view(d) { viewRecipe(d.id); }, edit(d) { editExisting(d.id); },
  restore(d) { change1(['recipes', d.id], null); render(); viewRecipe(d.id); },
  delrec(d) {
    const builtin = seed.recipes.some(r => r.id === d.id);
    if (!confirm(builtin ? 'Remove this recipe from your list?' : 'Delete this recipe? This can’t be undone.')) return;
    change1(['recipes', d.id], builtin ? { hidden: true } : null); render(); close();
  },
  new() { queue = []; edit({ ...blank(), rows: [{ name: '', qty: '', unit: '', aisle: 'Produce', per: false }] }); },
  match() { draft.rows = $('#dlg textarea[name=lines]').value.split('\n').map(x => x.trim()).filter(x => x && !/:$/.test(x)).map(lineToRow); drawRows(); toast('Shopping amounts updated'); },
  addrow() { draft.rows.push({ name: '', qty: '', unit: '', aisle: 'Produce', per: false }); drawRows(); },
  delrow(d, el) { draft.rows.splice(+el.closest('.row').dataset.i, 1); drawRows(); },
  skip() { if (queue.length) review(queue); else close(); },
  exportrec() {
    const mine = Object.values(S.recipes).filter(r => !r.hidden);
    if (!mine.length) return toast('You haven’t added any recipes yet');
    const used = new Set(mine.flatMap(r => [...r.batch, ...(r.per || [])].map(b => b[0])));
    download('my-recipes.json', { items: Object.fromEntries(Object.entries(S.items).filter(([k]) => used.has(k))), recipes: mine });
  },
  backup() { download(`meal-planner-backup-${iso(new Date())}.json`, S); },
  async install() { installEvent?.prompt(); installEvent = null; close(); }
};
document.addEventListener('click', e => { const el = e.target.closest('[data-a]'); if (el && !el.matches('input')) { if (el.type === 'submit' && el.form) e.preventDefault(); act[el.dataset.a]?.(el.dataset, el); } });
document.addEventListener('change', e => {
  const el = e.target;
  if (el.matches('input[type=checkbox][data-a]')) act[el.dataset.a](el.dataset, el);
  else if (el.matches('input[type=number][data-a]')) act[el.dataset.a](el.dataset, el);
  else if (el.id === 'pickall') pickList();
  else if (el.id === 'picks-slot') { picking.s = el.value; pickList(); }
  else if (el.id === 'kind') { kind = el.value; recipeCards(); }
  else if (el.id === 'files') readFiles([...el.files]);
  else if (el.closest('.row') && draft) {
    const r = draft.rows[el.closest('.row').dataset.i], k = el.dataset.k;
    r[k] = k === 'per' ? el.checked : el.value;
    if (k === 'name') { const hit = byName(el.value); if (hit) { r.unit ||= hit[1].unit; r.aisle = hit[1].aisle; } }
    if (k === 'name' || k === 'aisle') drawRows();
  }
});
document.addEventListener('input', e => {
  if (e.target.id === 'find') { find = e.target.value; recipeCards(); }
  if (e.target.id === 'pickq') pickList();
  if (e.target.id === 'pot') drawSplit();
  if (e.target.closest('form[data-f=have]')) drawLeft();
});
document.addEventListener('submit', async e => {
  const f = e.target, kindOf = f.dataset.f;
  if (!kindOf) return;
  e.preventDefault();
  if (kindOf === 'custom') {
    const name = f.elements.name.value.trim();
    if (!name) return;
    change([ref('custom', newId('x-')), { name, bought: false }]); render(); $('form[data-f=custom] input').focus();
  } else if (kindOf === 'print') {
    const e = f.elements;
    printPages({ weeks: +e.weeks.value, cal: e.cal.checked, list: e.list.checked, rec: e.rec.checked, blank: e.blank.checked, plan: e.amounts.value === 'plan' });
  } else if (kindOf === 'have') {
    const h = typedAmount();
    if (Number.isNaN(h.n)) return f.elements.n.focus();
    change([ref('have', having), h.n || before(week).food[having] ? h : null], [ref('bought', having), null]); render(); close();
    if (h.n) toast(owned(plan(), groceries(plan()).find(g => g.key === having)) ? 'Moved to Already have' : 'List updated');
  } else if (['setup', 'login', 'join'].includes(kindOf)) {
    const v = Object.fromEntries(new FormData(f)), b = f.querySelector('.main');
    v.cal = num(v.cal); b.disabled = true;
    try { const o = await api('POST', '/api/' + kindOf, v); if (kindOf !== 'login') { tab = 'today'; } const code = kindOf === 'login' && new URLSearchParams(location.hash.slice(1)).get('join'); if (code) return void await begin(); await enter(o); }
    catch (x) { f.querySelector('.err').textContent = x.message; b.disabled = false; }
  } else if (kindOf === 'me') account(async () => {
    const cal = num(f.elements.cal.value), size = num(f.elements.size.value);
    setMe(await api('PUT', '/api/me', { name: f.elements.name.value, targets: { ...ME.user.targets, ...(cal ? { cal } : {}) }, ...(size ? { size } : {}) }));
    render(); close(); toast('Saved');
  });
  else if (kindOf === 'password') account(async () => { await api('POST', '/api/password', { old: f.elements.old.value, new: f.elements.new.value }); close(); toast('Password changed. Other devices were signed out.'); });
  else if (kindOf === 'rename') account(async () => { setMe(await api('PUT', '/api/groups/' + gid, { name: f.elements.name.value })); render(); groupsDialog(); });
  else if (kindOf === 'newgroup') account(async () => { await flush(); const o = await api('POST', '/api/groups', { name: f.elements.name.value, ...(f.elements.copy.checked ? { copy: gid } : {}) }); setMe(o); await switchGroup(o.made); toast('Group created'); });
  else if (kindOf === 'usecode') account(async () => { await acceptInvite(f.elements.code.value); close(); });
  else if (kindOf === 'recipe') saveRecipe(f);
  else if (kindOf === 'paste') { const r = fromText(f.elements.text.value); if (r.lines.length) review([r]); else toast('Add a line that says Ingredients above the ingredients'); }
  else if (kindOf === 'link') {
    const b = f.querySelector('button'), url = f.elements.url.value.trim();
    b.disabled = true; b.textContent = 'Getting recipe…';
    try {
      const o = await api('POST', '/api/fetch', { url });
      review(findRecipes(o.data).slice(0, 1).map(x => fromLD(x, url)));
    } catch (x) { importDialog(x.message + (x.code === 422 ? ' Try pasting the text instead.' : '')); }
  }
});
document.addEventListener('toggle', e => { if (e.target.dataset?.s) store.set(e.target.dataset.s, e.target.open); }, true);
$('#dlg').addEventListener('cancel', () => { queue = []; });
addEventListener('hashchange', () => { go(location.hash); if (/^#join/.test(location.hash)) return void begin().catch(() => {}); const t = location.hash.slice(1); if (ME && t !== tab && TABS.includes(t)) { tab = t; render(); } });
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; });
// Left open overnight, the app moves on to the new day by itself.
let lastDate = iso(new Date());
function newDay() {
  const now = iso(new Date());
  if (now === lastDate || typing()) return;
  lastDate = now;
  if (tab === 'today' && day === null) week = monday();
  redraw();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S) { newDay(); refresh(); } });
addEventListener('online', () => S && refresh());
setInterval(() => { if (!document.hidden && S) { newDay(); refresh(); } }, 6000);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.go) go(e.data.go); });
}
begin().catch(() => { $('#main').innerHTML = '<p class="empty">Can’t reach the server. Check that the app is running, then reload.</p>'; });
