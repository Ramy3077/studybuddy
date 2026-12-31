'use strict';
/* The Atlas screen: the memory landscape, its time scrubber, the topic sheet, the fifteen-minute plan and the
   list view. Loaded before app.js, after terrain.js and exam.js; uses their helpers once the page is running. */

const DAY = 86400000;
const NO_LAND = LAND.SEA + LAND.BED / LAND.RELIEF; // draws as open sea bed: no estimate, so no height
const LEVELS = { high: 'High ground', low: 'Low ground', under: 'Under water', none: 'Uncharted' };
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

const atlas = {
  data: null, view: null, field: null, t: 0, picked: null, plan: false, play: null, change: null,
  mode: localStorage.getItem('sb_atlas') === 'list' ? 'list' : 'land',
  cur: null, goal: null, rate: 9, labels: [], zoom: 1, glFailed: false, load: 0,
  early: null, result: null, reward: null, steer: false, glide: 0,
};

/* ---- reading the data ---- */
/** Estimate for a concept at time t: {mean, low, high}, or null before its first answer. */
function estimateAt(c, t) {
  const tr = c.track;
  if (!tr.length || t < tr[0][0]) return null;
  let lo = 0, hi = tr.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tr[m][0] <= t) lo = m; else hi = m - 1; } // the last point at or before t
  const a = tr[lo], b = tr[Math.min(lo + 1, tr.length - 1)], k = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
  return { mean: a[1] + (b[1] - a[1]) * k, low: a[2] + (b[2] - a[2]) * k, high: a[3] + (b[3] - a[3]) * k };
}
function planItem(id) { return atlas.data.session.items.find((i) => i.concept_id === id); }
/** Recall if the fifteen minutes are done today. Only a best estimate exists for this, no range. */
function plannedAt(item, t) {
  const tr = item.track; let i = 0;
  while (i < tr.length - 2 && tr[i + 1][0] <= t) i++;
  const [a, b] = [tr[i], tr[i + 1]], k = Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0] || 1)));
  return a[1] + (b[1] - a[1]) * k;
}
/** What the screen shows for a concept right now: the estimate at the scrubber's date, with the plan if switched on. */
function shown(c) {
  const e = estimateAt(c, atlas.t), item = atlas.plan && atlas.t > atlas.data.now ? planItem(c.id) : null;
  if (!item) return e && { ...e, planned: false };
  return { mean: plannedAt(item, atlas.t), low: null, high: null, planned: true };
}
const levelOf = (e) => (!e ? 'none' : e.mean >= LAND.TREELINE ? 'high' : e.mean >= LAND.SEA ? 'low' : 'under');
/** Mist: how wide the 80% range is. None at 25 points or less, full with no answers. */
const mistOf = (e) => (e ? Math.max(0, Math.min(1, (e.high - e.low - 0.25) / 0.6)) : 1);
/** Wear: how much has gone since the topic was last answered. */
function wearOf(c, t, mean) {
  let from = null; for (const [at] of c.events) if (at <= t) from = at;
  const top = from === null ? null : estimateAt(c, from);
  return top ? Math.max(0, 1 - mean / top.mean) : 0;
}
const say = (p) => rangeText({ mean: p, low: p, high: p }).main;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const names = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
function dayWord(t) {
  const d = Math.round((t - atlas.data.now) / DAY);
  return d === 0 ? 'today' : d === -1 ? 'yesterday' : d === 1 ? 'tomorrow' : d < 0 ? `${-d} days ago` : `in ${d} days`;
}
/** Exam day is a calendar date, not a number of hours away: when the clocks change those can fall on different days. */
function onDate(t) {
  const d = atlas.data;
  return d && dated() && Math.abs(t - d.end) < 60000 ? new Date(`${d.exam_date}T12:00`) : new Date(t);
}
const dateOf = (t, long) => onDate(t).toLocaleDateString(undefined, long ? { weekday: 'long', day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short' });
const dated = () => atlas.data.status === 'upcoming' || atlas.data.status === 'today';
const endName = () => (dated() ? 'exam day' : 'two weeks from now');

/* ============================ LOAD ============================ */
async function loadProgress() {
  const body = $('atlas-body'), mine = ++atlas.load;
  stopPlay();
  if (!atlas.view) body.innerHTML = atlas.mode === 'list' ? skeletonList(6) : '<div class="land land-wait"></div>'; // the same shape as what follows, so nothing jumps
  try {
    const early = atlas.early; atlas.early = null;
    const d = (early && early.module === state.module && Date.now() - early.at < 60000 && await early.data) || await fetchLand();
    if (mine !== atlas.load || $('screen-progress').hidden) return;
    if (!d.concepts.length) { closeView(); body.innerHTML = emptyState('No topics yet', 'This module has no questions to revise from yet.'); return; }
    atlas.data = d; atlas.t = d.now; atlas.plan = false; atlas.picked = null;
    atlas.change = sinceLastTime(d);
    remember(d);
    buildAtlas();
  } catch (e) {
    if (mine !== atlas.load) return;
    closeView(); body.innerHTML = '';
    if (e.status === 403) body.appendChild(enrolCard(loadProgress)); else body.innerHTML = errorState(e.message);
  }
}
function fetchLand() { return api(`/api/landscape?module=${encodeURIComponent(state.module)}&today=${localToday()}`); }
/** Ask for the changed land while the last answer is still being read, so it is there at once. */
function fetchLandEarly() { atlas.early = { module: state.module, at: Date.now(), data: fetchLand().catch(() => null) }; }
function closeView() {
  stopPlay(); stopGlide(); atlas.reward = null;
  if (atlas.watch) { atlas.watch.forEach((o) => o.disconnect()); atlas.watch = null; }
  if (atlas.view) { atlas.view.destroy(); atlas.view = null; }
}
function leaveAtlas(forget) {
  atlas.load++; closeSheet(true); closeView(); atlas.result = null;
  if (forget) { atlas.data = null; atlas.early = null; $('atlas-body').innerHTML = ''; }
}
function atlasTheme() { if (atlas.view) { atlas.view.dark = document.documentElement.dataset.theme !== 'light'; atlas.view.draw(); } }

/* ---- what changed since the last look ---- */
function remember(d) {
  const means = {}; d.concepts.forEach((c) => { if (c.recall_now) means[c.id] = Number(c.recall_now.mean.toFixed(4)); });
  try { localStorage.setItem('sb_land', JSON.stringify({ user: state.user && state.user.id, module: state.module, at: d.now, means })); } catch { /* private mode: no comparison next time */ }
}
function sinceLastTime(d) {
  const old = safeParse(localStorage.getItem('sb_land'), null);
  if (!old || !old.means || old.module !== state.module || !state.user || old.user !== state.user.id) return null;
  const moves = d.concepts.map((c) => {
    const now = c.recall_now ? c.recall_now.mean : null, was = old.means[c.id] ?? null;
    return { c, was, now, by: (now ?? NO_LAND) - (was ?? NO_LAND), answered: c.events.some(([t]) => t > old.at) };
  }).filter((m) => m.now !== null && (Math.abs(m.by) >= 0.02 || m.answered));
  return moves.length ? { at: old.at, means: old.means, moves } : null;
}
function changeText() {
  const { moves, at } = atlas.change, out = atlas.result ? [`${atlas.result.correct} of ${atlas.result.asked} right.`] : [];
  const did = moves.filter((m) => m.answered), up = did.filter((m) => m.was !== null && m.by >= 0.02), fresh = did.filter((m) => m.was === null), down = did.filter((m) => m.was !== null && m.by <= -0.02);
  const worn = moves.filter((m) => !m.answered && m.by < 0);
  const step = (m) => (say(m.was) === say(m.now) ? 'a little' : `from ${say(m.was)} to ${say(m.now)}`);
  if (up.length) out.push(`${names(up.map((m) => `${m.c.name} rose ${step(m)}`))}.`);
  if (fresh.length) out.push(`${names(fresh.map((m) => m.c.name))} came out of the mist, at ${names(fresh.map((m) => say(m.now)))}.`);
  if ([...up, ...fresh].some((m) => !m.c.events.at(-1)[1])) out.push('A miss followed by reading the explanation counts as relearning. It fades fast, so come back to it.');
  if (down.length) out.push(`${names(down.map((m) => `${m.c.name} came down ${step(m)}`))}. That is the map becoming more accurate, not you knowing less.`);
  if (!up.length && !fresh.length && !down.length && did.length) out.push('Your new answers left the land about where it was.');
  if (worn.length && !did.length && !atlas.result) out.push(`${cap(dayWord(at))} is when you were last here. Since then the sea has taken a little of ${worn.length > 3 ? `${worn.length} topics` : names(worn.map((m) => m.c.name))}.`);
  return out.join(' ');
}

/** The ground plan is slow to work out (a few tenths of a second on a phone) and rarely changes, so keep the last one. */
function groundFor(d) {
  const ix = new Map(d.concepts.map((c, i) => [c.id, i])), links = d.links.map((l) => ({ a: ix.get(l.a), b: ix.get(l.b), strength: l.strength }));
  const detail = Math.min(window.innerWidth, window.innerHeight) < 600 ? 190 : 300;
  const key = JSON.stringify([detail, d.concepts.map((c) => [c.x, c.y]), links]);
  if (atlas.groundKey !== key) { atlas.ground = new LandField(d.concepts, links, detail); atlas.groundKey = key; }
  return atlas.ground;
}

/* ============================ BUILD ============================ */
function buildAtlas() {
  closeSheet(true); closeView();
  const d = atlas.data, body = $('atlas-body'); body.innerHTML = '';
  const canvas = el('canvas', { id: 'land-canvas', 'aria-hidden': 'true' });
  const tool = (label, sign, fn) => el('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onClick: fn }, sign);
  const stage = el('div', { class: d.concepts.length > 14 ? 'land many' : 'land', id: 'land' }, canvas,
    el('div', { class: 'land-labels', id: 'land-labels', role: 'group', 'aria-label': 'Topics on the map. Arrow keys move between them.' }),
    el('div', { class: 'land-title' },
      el('p', { class: 'eyebrow' }, 'What you remember ', el('span', { class: 'land-kind', id: 'land-kind' })),
      el('h2', { class: 'display screen-title', id: 'land-date' }),
      el('p', { class: 'land-sum', id: 'land-sum', role: 'status' })),
    el('div', { class: 'land-tools' },
      tool('Zoom in', '+', () => zoomBy(1.25)), tool('Zoom out', '−', () => zoomBy(0.8)),
      tool('Turn left', '↺', () => turnBy(-0.35)), tool('Turn right', '↻', () => turnBy(0.35)),
      el('button', { class: 'btn ghost sm land-home', id: 'land-home', type: 'button', hidden: true, onClick: goHome }, 'Whole map')));
  const views = el('div', { class: 'seg land-views', role: 'group', 'aria-label': 'View' },
    ...[['land', 'Landscape'], ['list', 'List']].map(([m, label]) => el('button', { class: 'seg-btn', type: 'button', 'data-mode': m, onClick: () => setMode(m) }, label)));
  stage.append(views);
  body.append(stage, el('div', { class: 'land-bar' }, timeControl()), el('ul', { class: 'land-list', id: 'land-list', 'aria-label': 'Topics' }),
    el('div', { class: 'land-below' }, sessionCard(), keyCard()));

  const n = d.concepts.length;
  atlas.cur = { h: new Array(n).fill(NO_LAND), m: new Array(n).fill(1), w: new Array(n).fill(0), g: new Array(n).fill(NO_LAND), ghost: 0, est: 0 };
  atlas.zoom = 1; atlas.steer = false; atlas.reward = null;
  try {
    atlas.view = new LandView(canvas, { onFrame: placeLabels, still: calm.matches });
    atlas.field = groundFor(d);
    atlas.view.setField(atlas.field); atlas.view.onStep = settle; atlasTheme(); atlas.glFailed = false;
    const ro = new ResizeObserver(() => { if (atlas.view) { if (!atlas.reward || !atlas.reward.close) frameStage(); atlas.view.draw(); } }); ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => { if (atlas.view) atlas.view.setVisible(e.isIntersecting); }); io.observe(canvas);
    atlas.watch = [ro, io];
  } catch (e) { console.warn('landscape:', e.message); if (atlas.view) atlas.view = null; atlas.glFailed = true; }
  buildLabels(); wireStage(canvas); setMode(atlas.glFailed ? 'list' : atlas.mode, true);
  refresh();
  arrive(); // the land is where it is from the first frame: it never seems to say that more was forgotten
  if (!calm.matches && atlas.view) { if (atlas.change && atlas.change.moves.some((m) => Math.abs(m.by) >= 0.02)) startReward(); else approach(); }
  if (atlas.view) atlas.view.draw();
}
/** First sight: come in low over the water and settle in front of the land. */
function approach() {
  const v = atlas.view; if (!v) return;
  Object.assign(v.cam, v.goal, { yaw: v.goal.yaw + 0.42, zoom: v.goal.zoom * 0.66, pitch: Math.max(0.3, v.goal.pitch - 0.13) });
  v.fly(3.2, 0);
}
/* ---- coming back from revising ----
   One movement: stand in front of the topic as it was, watch it go to where it is now, then step back to the whole map.
   Everything ends exactly on the new estimate, and nothing on the way goes past it. */
function startReward() {
  const d = atlas.data, v = atlas.view, { moves, means } = atlas.change;
  const items = moves.filter((m) => Math.abs(m.by) >= 0.02).sort((a, b) => Number(b.answered) - Number(a.answered) || b.by - a.by).map((m, k) => {
    const i = d.concepts.indexOf(m.c), node = atlas.field.nodes[i], was = means[m.c.id] ?? null;
    return { i, from: was ?? NO_LAND, to: m.now, mist: was === null ? 1 : null, wear: was === null ? 0 : wearOf(m.c, atlas.change.at, was), up: m.answered && m.by > 0, delay: 0.9 + Math.min(k, 5) * 0.5, x: node.x, z: -node.y, did: m.answered };
  });
  const near = items.filter((q) => q.did), f = atlas.field, cur = atlas.cur;
  items.forEach((q) => { cur.h[q.i] = q.from; q.m0 = q.mist ?? Math.min(1, cur.m[q.i] + 0.25); cur.m[q.i] = q.m0; cur.w[q.i] = q.wear; });
  atlas.reward = { t: 0, items, end: Math.max(...items.map((q) => q.delay)) + 2.6, close: near.length > 0 }; atlas.stale = true;
  if (near.length) {
    const cx = near.reduce((a, q) => a + q.x, 0) / near.length, cz = near.reduce((a, q) => a + q.z, 0) / near.length, wide = Math.max(...near.map((q) => Math.hypot(q.x - cx, q.z - cz)));
    Object.assign(v.goal, { fx: (cx - f.x0 - f.w / 2) * 0.92, fz: (cz - f.z0 - f.d / 2) * 0.92, zoom: Math.max(1.05, 1.75 - wide * 0.55), pitch: narrowMap() ? v.goal.pitch : 0.42 });
    Object.assign(v.cam, v.goal, { zoom: v.goal.zoom * 0.90 }); v.fly(atlas.reward.end - 0.4, 0);
  } else approach();
  v.wake(atlas.reward.end + 4); if (near.length) $('land-sum').classList.add('later');
}
/** Moves the reward on by dt. Returns whether it is still going. */
function stepReward(dt) {
  const r = atlas.reward, { cur, goal, view } = atlas; if (!r) return false;
  r.t += dt; const glow = [];
  r.items.forEach((q) => {
    const k = Math.max(0, Math.min(1, (r.t - q.delay) / 2.3)), e = k * k * k * (k * (k * 6 - 15) + 10);
    cur.h[q.i] = q.from + (q.to - q.from) * e; cur.m[q.i] = q.m0 + (goal.m[q.i] - q.m0) * e; cur.w[q.i] = q.wear + (goal.w[q.i] - q.wear) * e;
    const shine = Math.min(1, Math.max(0, (r.t - q.delay) / 0.5)) * Math.min(1, Math.max(0, (q.delay + 3.6 - r.t) / 1.6));
    if (q.up && shine > 0) glow.push([q.x, q.z, k, shine]);
    atlas.labels[q.i].node.classList.toggle('rising', q.up && k > 0 && k < 1);
  });
  view.rises = glow; view.dirtyHeights = true;
  if (r.t > r.end && r.close) { r.close = false; if (!atlas.steer) { frameStage(); view.fly(2.4, 0.04); } }
  if (r.t > r.end + 1.4) { atlas.reward = null; view.rises = []; atlas.labels.forEach((l) => l.node.classList.remove('rising')); }
  return true;
}
const narrowMap = () => atlas.view.canvas.clientWidth < 760 && atlas.field.nodes.length > 14;
function goHome() { if (!atlas.view) return; atlas.zoom = 1; atlas.steer = false; atlas.view.goal.yaw = 0; atlas.view.goal.pitch = narrowMap() ? MAP_TILT : TILT; closeSheet(); frameStage(); atlas.view.fly(1.4, 0.06); showHome(); }
function showHome() { const b = $('land-home'); if (!b || !atlas.view) return; const g = atlas.view.goal; b.hidden = Math.abs(g.yaw) < 0.05 && Math.abs(atlas.zoom - 1) < 0.05; }
function setMode(m, quiet) {
  if (!atlas.glFailed && !quiet) { atlas.mode = m; localStorage.setItem('sb_atlas', m); }
  const list = m === 'list';
  $('land').classList.toggle('as-list', list); $('land-list').hidden = !list;
  document.querySelectorAll('.land-views [data-mode]').forEach((b) => { const on = b.dataset.mode === m; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); if (b.dataset.mode === 'land') b.disabled = atlas.glFailed; });
  if (atlas.glFailed && !document.querySelector('.land-nogl')) $('land-list').before(el('p', { class: 'muted small land-nogl', text: 'This browser cannot draw the landscape, so here is the same information as a list.' }));
  if (list && !quiet) paintList(atlas.data.concepts.map(shown));
  if (!list && atlas.view) { frameStage(); atlas.view.wake(4); }
}

/* ============================ STATE TO SCREEN ============================ */
/** Everything that depends on the date, the plan or the selection. */
function refresh() {
  const d = atlas.data, t = atlas.t, future = t > d.now + 60000;
  const vals = d.concepts.map(shown), today = d.concepts.map((c) => estimateAt(c, d.now)), bare = d.concepts.map((c) => estimateAt(c, t));
  const before = !future && atlas.change && t === d.now ? atlas.change.means : null;
  const ghosts = before ? d.concepts.map((c) => before[c.id] ?? null) : atlas.plan && future ? bare.map((e) => e && e.mean) : today.map((e) => e && e.mean);
  atlas.goal = {
    h: vals.map((e) => (e ? e.mean : NO_LAND)), w: vals.map((e, i) => (e && !e.planned ? wearOf(d.concepts[i], t, e.mean) : 0)),
    m: vals.map((e, i) => mistOf(e && !e.planned ? e : bare[i])), g: ghosts.map((g) => g ?? NO_LAND), ghost: future || before ? 1 : 0, est: future ? 1 : 0,
  };
  if (atlas.view) {
    const p = atlas.picked && d.concepts.find((c) => c.id === atlas.picked);
    atlas.view.sunAt = d.start && t < d.now ? Math.max(0, (t - d.start) / (d.now - d.start || 1)) : 1;
    atlas.view.pick = p ? { x: atlas.field.nodes[d.concepts.indexOf(p)].x, z: -atlas.field.nodes[d.concepts.indexOf(p)].y } : null;
    if (calm.matches) arrive();
    atlas.view.draw();
  }
  $('land').classList.toggle('est', future);
  const kind = future ? 'Estimate' : t < d.now - 60000 ? 'What happened' : 'Now';
  $('land-kind').textContent = kind; $('land-kind').className = `land-kind ${future ? 'est' : ''}`;
  $('land-date').textContent = Math.abs(t - d.now) < 60000 ? 'Today' : Math.abs(t - d.end) < 60000 && dated() ? 'Exam day' : dateOf(t, true);
  $('land-sum').textContent = summary(vals, future);
  paintTime(); paintLabels(vals);
  if (!$('land-list').hidden) paintList(vals); // rebuilt only when it can be seen
}
function summary(vals, future) {
  const d = atlas.data, n = vals.length, dry = vals.filter((e) => e && e.mean >= LAND.SEA).length, some = vals.filter(Boolean).length;
  if (atlas.change && atlas.t === d.now) return changeText();
  if (!d.start) return 'Nothing is charted yet. Each topic you answer on comes up out of the mist.';
  if (atlas.t < d.now - 60000) {
    const given = d.concepts.reduce((s, c) => s + c.events.filter(([t]) => t <= atlas.t).length, 0);
    if (!given) return 'Before your first answer. Nothing charted yet.';
    return `By then you had given ${plural(given, 'answer')} on ${plural(some, 'topic')}. ${dry === some ? (some === 1 ? 'It' : 'All of them') : `${dry} of ${some}`} stood above water.`;
  }
  const nowDry = d.concepts.filter((c) => c.recall_now && c.recall_now.mean >= LAND.SEA), lost = nowDry.filter((c) => { const v = vals[d.concepts.indexOf(c)]; return v && v.mean < LAND.SEA; });
  if (future && atlas.plan) return `With fifteen minutes today, ${dry} of ${n} topics stand above water ${dated() ? 'by' : 'on'} this date. The dashed line is the shore without them.`;
  if (future) return `If you did nothing more, ${lost.length ? `${names(lost.length > 3 ? [`${lost.length} topics`] : lost.map((c) => c.name))} would slip under. Not gone: relearning is quicker than learning.` : 'the shores would draw in, but everything above water now would still be there.'}`;
  const end = d.concepts.filter((c) => { const e = estimateAt(c, d.end); return c.recall_now && c.recall_now.mean >= LAND.SEA && e.mean < LAND.SEA; }).length;
  if (d.end <= d.now) return `${dry} of ${plural(n, 'topic')} above water, and the exam is today. Trust what is standing.`;
  return `${dry} of ${plural(n, 'topic')} above water. ${end ? `${end} would slip under by ${dated() ? 'exam day' : 'then, two weeks from now,'} if left alone.`.replace('by then, two weeks from now,', 'within two weeks') : !dry ? 'They come back faster than they were first learned.' : `Left alone, ${dry === 1 ? 'it' : 'they'} would still be there ${dated() ? 'on exam day' : 'in two weeks'}.`}`;
}
/** Per frame: ease what is drawn towards what is true. Returns whether anything is still moving. */
function settle(dt) {
  const { cur, goal, view, field } = atlas; if (!goal) return false;
  const going = stepReward(dt), busy = going ? new Set(atlas.reward ? atlas.reward.items.map((q) => q.i) : []) : null;
  const k = 1 - Math.exp(-dt * atlas.rate), q = 1 - Math.exp(-dt * 6); let left = 0, lost = 0;
  for (const key of ['h', 'm', 'w']) for (let i = 0; i < cur[key].length; i++) {
    if (busy && busy.has(i)) continue;
    const e = goal[key][i] - cur[key][i], step = Math.abs(e) < 0.0008 ? e : e * k;
    if (key === 'h' && step < 0 && cur.h[i] > LAND.SEA - 0.1) lost -= step;
    cur[key][i] += step; if (step === e) cur[key][i] = goal[key][i]; left = Math.max(left, Math.abs(goal[key][i] - cur[key][i]));
  }
  for (const key of ['ghost', 'est']) { const e = goal[key] - cur[key]; cur[key] = Math.abs(e) < 0.01 ? goal[key] : cur[key] + e * q; left = Math.max(left, Math.abs(goal[key] - cur[key])); }
  // While land is being lost the surf is heavier and the shallows run with silt. Both clear when it stops.
  const surge = view.still ? 0 : Math.min(1, (lost / Math.max(dt, 0.004)) * 2.2); view.surge += (surge - view.surge) * (1 - Math.exp(-dt * (surge > view.surge ? 5 : 1.1))); if (view.surge < 0.01) view.surge = 0;
  const moved = left > 0 || atlas.stale || going; atlas.stale = left > 0;
  cur.g = goal.g;
  if (moved || atlas.ghostKey !== goal.g) { atlas.ghostKey = goal.g; field.shape(cur.h, cur.g, cur.m, cur.w); view.dirtyHeights = true; }
  view.est = cur.est; view.ghostOn = cur.ghost;
  if (left === 0) atlas.rate = 9;
  return moved || view.surge > 0;
}
/** No motion wanted: be there already. */
function arrive() { const g = atlas.goal; Object.assign(atlas.cur, { h: [...g.h], m: [...g.m], w: [...g.w], g: g.g, ghost: g.ghost, est: g.est }); atlas.stale = true; if (atlas.view) atlas.view.draw(); }

/* ============================ LABELS ============================ */
function buildLabels() {
  const box = $('land-labels'); box.innerHTML = '';
  atlas.labels = atlas.data.concepts.map((c, i) => {
    const node = el('button', { class: 'peak', type: 'button', 'data-id': c.id, onClick: () => openSheet(c.id, node) },
      el('span', { class: 'peak-dot', 'aria-hidden': 'true' }), el('span', { class: 'peak-text' }, el('b', { text: c.name }), el('i', {})));
    node.addEventListener('keydown', (e) => walk(e, i));
    return { c, node, w: 0, h: 0 };
  });
  // Tab order runs west to east, like reading.
  [...atlas.labels].sort((a, b) => a.c.x - b.c.x).forEach((l) => box.appendChild(l.node));
}
function paintLabels(vals) {
  const items = atlas.data.session.items;
  atlas.labels.forEach((l, i) => {
    const e = vals[i], lv = levelOf(e), rank = atlas.t < atlas.data.now - 60000 ? -1 : items.findIndex((p) => p.concept_id === l.c.id); // the plan is for today: no numbers in the past
    l.level = lv; l.rank = rank; l.said = '';
    const text = e ? say(e.mean) : 'no answers yet', look = `${lv}|${rank}|${atlas.picked === l.c.id}|${text}`;
    if (l.look === look) return; // most frames of a playback change nothing here, and measuring text is slow
    l.look = look;
    l.node.className = `peak ${lv}${rank >= 0 ? ' in-plan' : ''}${atlas.picked === l.c.id ? ' picked' : ''}`;
    l.node.querySelector('.peak-dot').textContent = rank >= 0 ? String(rank + 1) : '';
    l.node.querySelector('i').textContent = text;
    l.node.setAttribute('aria-label', `${l.c.name}: ${text}, ${LEVELS[lv].toLowerCase()}${rank >= 0 ? `, number ${rank + 1} in your fifteen minutes` : ''}`);
    l.w = 0;
  });
  if (atlas.view) atlas.view.draw();
}
function placeLabels(view) {
  const W = view.canvas.clientWidth, H = view.canvas.clientHeight, taken = [];
  const title = document.querySelector('.land-title'); if (title) taken.push([0, 0, title.offsetLeft + title.offsetWidth, title.offsetTop + title.offsetHeight]);
  const tools = document.querySelector('.land-tools'); if (tools) taken.push([tools.offsetLeft, tools.offsetTop, W, tools.offsetTop + tools.offsetHeight]);
  const sheet = $('land-sheet'); if (sheet) { const r = sheet.getBoundingClientRect(), o = view.canvas.getBoundingClientRect(); taken.push([r.left - o.left, r.top - o.top, r.right - o.left, r.bottom - o.top]); }
  const fresh = new Set(atlas.change ? atlas.change.moves.filter((m) => m.answered).map((m) => m.c.id) : []); // just revised: named before the others
  const order = atlas.labels.map((l, i) => ({ l, i, p: (l.c.id === atlas.picked ? 100 : 0) + (fresh.has(l.c.id) ? 20 : 0) + (l.rank >= 0 ? 10 - l.rank : 0) + (l.level === 'under' ? 2 : 0) })).sort((a, b) => b.p - a.p);
  const spots = order.map(({ l, i }) => ({ l, at: view.project(view.field.nodes[i].x, Math.max(0, elevation(atlas.cur.h[i])) + 0.03, -view.field.nodes[i].y) }));
  view.canvas.classList.add('ready');
  // Leave the hills themselves in view: a label may sit above or beside one, not on it.
  const hill = W < 760 ? 18 : 30;
  if (atlas.reward) atlas.reward.items.forEach((q) => { const l = atlas.labels[q.i], h = atlas.cur.h[q.i], text = h < 0.02 ? 'no answers yet' : say(h); if (l.said !== text) { l.said = text; l.look = ''; l.node.querySelector('i').textContent = text; } });
  spots.forEach(({ l, at }) => taken.push([at.x - 9, at.y - 9, at.x + 9, at.y + 9], l.level === 'under' || l.level === 'none' ? [0, 0, 0, 0] : [at.x - hill, at.y, at.x + hill, at.y + hill * 1.3]));
  spots.forEach(({ l, at }) => {
    const t = l.node.lastChild;
    if (!l.w) { l.node.classList.remove('mini'); t.style.width = ''; const wide = Math.max(...[...t.children].map((q) => { const r = document.createRange(); r.selectNodeContents(q); return Math.max(0, ...[...r.getClientRects()].map((k) => k.width)); })); t.style.width = `${Math.ceil(wide) + 21}px`; l.w = t.offsetWidth; l.h = t.offsetHeight; } // the box fits the words, not the longest it could be
    const clash = (r) => r[0] < 4 || r[2] > W - 4 || r[1] < 4 || r[3] > H - 4 || taken.some((q) => q[0] < r[2] && q[2] > r[0] && q[1] < r[3] && q[3] > r[1]);
    const { x, y } = at, { w, h } = l;
    const tries = [[x - w / 2, y - h - 12], [x - w / 2, y + 13], [x + 14, y - h / 2], [x - w - 14, y - h / 2], [x - w * 0.15, y - h - 12], [x - w * 0.85, y - h - 12], [x - w * 0.15, y + 13], [x - w * 0.85, y + 13]];
    const spot = tries.find(([a, b]) => !clash([a - 2, b - 2, a + w + 2, b + h + 2]));
    l.node.classList.toggle('mini', !spot);
    l.node.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    l.at = at;
    if (spot) { t.style.transform = `translate(${(spot[0] - x).toFixed(1)}px,${(spot[1] - y).toFixed(1)}px)`; taken.push([spot[0], spot[1], spot[0] + w, spot[1] + h]); }
  });
}
/** Arrow keys go to the nearest topic in that direction, as it looks on the map. */
function walk(e, i) {
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!dir) return;
  e.preventDefault();
  const from = atlas.labels[i].at; if (!from) return;
  let best = null, score = Infinity;
  atlas.labels.forEach((l) => { if (!l.at || l === atlas.labels[i]) return; const dx = l.at.x - from.x, dy = l.at.y - from.y, along = dx * dir[0] + dy * dir[1], off = Math.abs(dx * dir[1]) + Math.abs(dy * dir[0]); if (along > 4 && along + off * 2 < score) { score = along + off * 2; best = l; } });
  if (best) best.node.focus({ preventScroll: true });
}

/* ============================ STAGE INPUT ============================ */
function zoomBy(k) { if (!atlas.view) return; atlas.zoom = Math.max(0.8, Math.min(3, atlas.zoom * k)); atlas.steer = true; atlas.view.hold(); frameStage(); atlas.view.wake(3); showHome(); }
function turnBy(a) { if (!atlas.view) return; atlas.steer = true; atlas.view.hold(); atlas.view.goal.yaw = Math.max(-1.2, Math.min(1.2, atlas.view.goal.yaw + a)); atlas.view.wake(3); showHome(); }
/** Keep the land in the part of the stage that nothing covers, and move in on a chosen topic. */
function frameStage() {
  const v = atlas.view; if (!v) return;
  const W = v.canvas.clientWidth || 1, H = v.canvas.clientHeight || 1, narrow = W < 760, sheet = $('land-sheet');
  const f = atlas.field, c = atlas.picked && f.nodes[atlas.data.concepts.findIndex((x) => x.id === atlas.picked)], title = document.querySelector('.land-title');
  v.inset = { left: narrow ? 0.03 : 0.05, right: !narrow && sheet ? Math.min(0.5, (sheet.offsetWidth + 30) / W) : narrow ? 0.03 : 0.05, top: narrow ? Math.min(0.42, (title.offsetHeight + 34) / H) : 0.17, bottom: narrow && sheet && v.canvas.getBoundingClientRect().bottom > sheet.offsetTop ? Math.min(0.6, (v.canvas.getBoundingClientRect().bottom - window.innerHeight + sheet.offsetHeight) / H) : narrow ? 0.05 : 0.13 };
  const tools = document.querySelector('.land-tools'); if (narrowMap() && tools && !sheet) v.inset.bottom = Math.min(0.3, (H - tools.offsetTop + 12) / H); // a big module on a phone ends above the buttons, so they cover no topic
  if (c) { v.inset.top = Math.min(v.inset.top, narrow ? 0.2 : 0.15); }
  v.goal.fx = c ? (c.x - (f.x0 + f.w / 2)) * 0.9 : 0; v.goal.fz = c ? (-c.y - (f.z0 + f.d / 2)) * 0.9 : 0;
  v.goal.zoom = atlas.zoom * (c ? 1.5 : 1);
  if (!narrowMap() && !atlas.steer) v.goal.pitch = c ? 0.41 : TILT; // lower, to stand in front of the one chosen
  if (narrow && f.nodes.length > 14) v.goal.pitch = Math.max(v.goal.pitch, MAP_TILT); // a big module on a tall screen: look down on it, more like a map
}
function wireStage(cv) {
  const pts = new Map(); let moved = 0, pinch = 0, push = 0, last = 0;
  cv.addEventListener('pointerdown', (e) => { pts.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; pinch = 0; push = 0; last = e.timeStamp; if (atlas.view) atlas.view.spin = 0; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId), v = atlas.view; if (!p || !v) return;
    const dx = e.clientX - p[0], dy = e.clientY - p[1]; pts.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.abs(dx) + Math.abs(dy);
    if (moved > 8 && !atlas.steer) { atlas.steer = true; v.hold(); }
    if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoomBy(d / pinch); pinch = d; return; }
    v.goal.yaw = Math.max(-1.2, Math.min(1.2, v.goal.yaw - dx * 0.006));
    const gap = Math.max(4, e.timeStamp - last); last = e.timeStamp; push = push * 0.6 + (-dx * 0.006 / gap) * 1000 * 0.4;
    if (e.pointerType === 'mouse') v.goal.pitch = Math.max(0.4, Math.min(1.05, v.goal.pitch + dy * 0.004));
    v.wake(3); showHome();
  });
  const up = (e) => {
    if (!pts.delete(e.pointerId)) return;
    if (moved > 8 && atlas.view && !atlas.view.still && e.timeStamp - last < 60 && Math.abs(push) > 0.25) { atlas.view.spin = Math.max(-2.4, Math.min(2.4, push)); atlas.view.wake(3); } // let go while moving and it carries on a little
    if (e.type !== 'pointerup' || moved > 8) return;
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let best = null, bd = 70;
    atlas.labels.forEach((l) => { if (!l.at) return; const d = Math.hypot(l.at.x - x, (l.at.y + 16 - y) * 1.1); if (d < bd) { bd = d; best = l; } });
    if (best) openSheet(best.c.id, best.node); else closeSheet();
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', (e) => { if (!e.ctrlKey) return; e.preventDefault(); zoomBy(Math.exp(-e.deltaY * 0.01)); }, { passive: false });
}

/* ============================ TIME ============================ */
/* Past and future each run evenly, but at their own scale, so a fortnight ahead is not squeezed by months behind. */
function timeScale() {
  const d = atlas.data, start = d.start ? d.start - DAY / 2 : d.now, past = d.now - start, ahead = d.end - d.now;
  const mid = !past ? 0 : !ahead ? 1 : Math.max(0.4, Math.min(0.64, past / (past + ahead)));
  return { start, mid, to: (t) => (t <= d.now ? (past ? ((t - start) / past) * mid : 0) : mid + ((t - d.now) / ahead) * (1 - mid)), from: (p) => (p <= mid && past ? start + (p / mid) * past : ahead ? d.now + ((p - mid) / (1 - mid)) * ahead : d.now) };
}
function timeControl() {
  const d = atlas.data, s = timeScale(), NS = 'http://www.w3.org/2000/svg';
  const range = el('input', { type: 'range', id: 'land-range', min: 0, max: 1000, step: 1, 'aria-label': 'Date shown' });
  const at = (p) => { const was = atlas.t; if (Math.abs(p - s.mid) < 0.014) p = s.mid; const t = p === s.mid ? d.now : p >= 1 ? d.end : s.from(p); if (t === d.now && was !== d.now && navigator.vibrate && !calm.matches) navigator.vibrate(8); atlas.rate = 14; goToTime(t); };
  let v = 0, lp = 0, lt = 0, lm = 0;
  range.addEventListener('pointerdown', () => { stopGlide(); v = 0; lt = lm = 0; });
  range.addEventListener('pointermove', (e) => { lm = e.timeStamp; });
  range.addEventListener('input', () => { // timed by when the finger moved, not by when a busy page got round to it
    stopPlay(); stopGlide(); const p = range.value / 1000, now = lm || performance.now();
    if (lt && now - lt < 160) v = v * 0.5 + ((p - lp) / Math.max(8, now - lt)) * 1000 * 0.5; else v = 0; lp = p; lt = now; at(p);
  });
  // Weight: let go while it is moving and it runs on, slowing down, and stops at today or at either end.
  range.addEventListener('pointerup', (e) => {
    if (calm.matches || e.timeStamp - lt > 90 || Math.abs(v) < 0.25) return;
    let p = lp, prev = performance.now(); v = Math.max(-1.6, Math.min(1.6, v)); const side = Math.sign(p - s.mid);
    const run = (now) => {
      const dt = Math.min(0.05, (now - prev) / 1000); prev = now; p += v * dt; v *= Math.exp(-dt * 4.2);
      const home = side && Math.sign(p - s.mid) !== side; if (home) p = s.mid; p = Math.max(0, Math.min(1, p)); at(p);
      atlas.glide = home || p <= 0 || p >= 1 || Math.abs(v) < 0.03 ? 0 : requestAnimationFrame(run);
    };
    atlas.glide = requestAnimationFrame(run);
  });
  range.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -7, PageUp: 7 }[e.key]; if (!by) return;
    e.preventDefault(); stopPlay(); stopGlide();
    let t = d.now + (Math.round((atlas.t - d.now) / DAY) + by) * DAY; // whole days either side of now
    goToTime(Math.max(s.start, Math.min(d.end, t)));
  });
  const track = document.createElementNS(NS, 'svg'); track.setAttribute('class', 'land-track'); track.setAttribute('aria-hidden', 'true');
  const add = (tag, a) => { const n = document.createElementNS(NS, tag); for (const k in a) n.setAttribute(k, a[k]); track.appendChild(n); return n; };
  const x = (t) => `${(s.to(t) * 100).toFixed(2)}%`, mid = `${s.mid * 100}%`;
  for (let t = d.now - Math.floor((d.now - s.start) / DAY) * DAY, i = Math.round((t - d.now) / DAY); t <= d.end + 1000; t += DAY, i++) add('line', { x1: x(t), x2: x(t), y1: 15, y2: i % 7 ? 19 : 22, class: i % 7 ? 'day' : 'day week' });
  if (s.mid > 0) add('line', { x1: 0, x2: mid, y1: 17, y2: 17, class: 'past' });
  add('line', { x1: mid, x2: '100%', y1: 17, y2: 17, class: 'ahead' });
  d.concepts.forEach((c) => c.events.forEach(([t, ok]) => add('circle', { cx: x(t), cy: ok ? 9 : 25, r: 2.6, class: ok ? 'hit' : 'miss', 'data-c': c.id })));
  add('line', { x1: mid, x2: mid, y1: 2, y2: 32, class: 'today' });
  const btn = (id, label, fn) => el('button', { class: 'btn ghost sm', type: 'button', id, onClick: fn }, label);
  return el('div', { class: 'land-time' },
    el('div', { class: 'land-scrub', id: 'land-scrub' }, track, range, el('output', { class: 'land-when', id: 'land-when', 'aria-hidden': 'true' })),
    el('div', { class: 'land-ends', 'aria-hidden': 'true' },
      s.mid > 0 ? el('span', { text: `First answer, ${dateOf(d.start)}` }) : null,
      el('span', { class: 'mid', style: `left:${s.mid * 100}%`, text: 'Today' }), el('span', { class: 'last', text: d.end > d.now ? dated() ? `Exam, ${dateOf(d.end)}` : 'In 2 weeks' : '' })),
    el('div', { class: 'land-play' },
      d.start ? btn('land-replay', calm.matches ? 'Go to the first answer' : 'Play from the start', () => run(s.start, d.end, 12)) : null,
      d.end > d.now ? btn('land-forward', calm.matches ? (dated() ? 'Go to exam day' : 'Go two weeks on') : dated() ? 'Run to exam day' : 'Run two weeks', () => run(d.now, d.end, 6)) : null,
      btn('land-today', 'Today', () => { stopPlay(); stopGlide(); atlas.rate = 4; goToTime(d.now); }),
      d.start ? el('span', { class: 'land-dots muted small' }, el('i', { class: 'hit' }), 'right', el('i', { class: 'miss' }), 'missed') : null));
}
function paintTime() {
  const s = timeScale(), r = $('land-range'), d = atlas.data, p = s.to(atlas.t);
  r.value = Math.round(p * 1000); $('land-scrub').style.setProperty('--p', p.toFixed(4)); $('land-when').textContent = atlas.t === d.now ? 'Today' : dateOf(atlas.t);
  $('land-scrub').classList.toggle('est', atlas.t > d.now); $('land-today').disabled = atlas.t === d.now;
  r.setAttribute('aria-valuetext', `${dateOf(atlas.t, true)}, ${dayWord(atlas.t)}, ${atlas.t > d.now ? 'estimate' : 'what happened'}`);
  document.querySelectorAll('.land-track circle').forEach((c) => c.classList.toggle('mine', c.dataset.c === atlas.picked));
  document.querySelector('.land-track').classList.toggle('one', !!atlas.picked);
}
function stopGlide() { cancelAnimationFrame(atlas.glide); atlas.glide = 0; }
function goToTime(t) {
  if (t !== atlas.data.now) { atlas.change = null; atlas.result = null; }
  $('land-sum').classList.remove('later');
  if (atlas.reward) { atlas.reward = null; if (atlas.view) atlas.view.rises = []; atlas.labels.forEach((l) => l.node.classList.remove('rising')); if (!atlas.steer) frameStage(); }
  if (t <= atlas.data.now) setPlan(false, true); atlas.t = t; refresh(); if (atlas.view) atlas.view.wake(3); }
function run(from, to, seconds) {
  const same = atlas.play && atlas.play.from === from; stopPlay(); stopGlide(); if (same) return; // second press stops
  if (calm.matches) { goToTime(from < atlas.data.now ? atlas.data.start : to); return; }
  const s = timeScale(), a = s.to(from), b = s.to(to), p = { from, raf: 0 }; let t0 = null;
  $('land-sum').setAttribute('aria-live', 'off'); // a screen reader hears where it ends, not every step
  atlas.play = p; atlas.rate = 12; if (atlas.view) atlas.view.wake(seconds + 3);
  const btn = $(from < atlas.data.now ? 'land-replay' : 'land-forward'); p.btn = btn; p.text = btn.textContent; btn.textContent = 'Stop'; $('land-scrub').classList.add('running');
  const step = (now) => {
    t0 = t0 ?? now; const k = Math.min(1, (now - t0) / (seconds * 1000)), at = a + (b - a) * k;
    if (k >= 1) stopPlay();
    goToTime(k >= 1 ? to : s.from(at));
    if (atlas.view && !atlas.steer && !atlas.picked) { atlas.view.goal.yaw = k >= 1 ? 0 : 0.20 * Math.sin(k * Math.PI * 2) * Math.sin(k * Math.PI); } // a slow look around while time runs
    if (k < 1) p.raf = requestAnimationFrame(step);
  };
  p.raf = requestAnimationFrame(step);
}
function stopPlay() { const p = atlas.play; if (!p) return; atlas.play = null; cancelAnimationFrame(p.raf); const sum = $('land-sum'); if (sum) sum.setAttribute('aria-live', 'polite'); if (p.btn) p.btn.textContent = p.text; const sc = $('land-scrub'); if (sc) sc.classList.remove('running'); }

/* ============================ FIFTEEN MINUTES ============================ */
function sessionCard() {
  const { session: s, now, end, status } = atlas.data, when = status === 'today' ? 'today' : dated() ? `on ${dateOf(end)}` : 'two weeks from now';
  const card = el('div', { class: 'card land-session' }, el('p', { class: 'eyebrow', text: 'Your best fifteen minutes' }));
  if (!s.items.length) { card.append(el('h3', { class: 'card-title', text: 'Nothing to do right now' }), el('p', { class: 'muted', text: s.note })); return card; }
  card.append(el('h3', { class: 'card-title', text: `${plural(s.items.length, 'topic')}, one question each` }),
    el('p', { class: 'muted', text: `Of everything you could go over in that time today, this raises what you are likely to remember ${when} the most.` }));
  const list = el('ol', { class: 'today-list' });
  s.items.forEach((i) => list.appendChild(el('li', {},
    el('button', { class: 'linkish today-name', type: 'button', onClick: (e) => openSheet(i.concept_id, e.currentTarget) }, i.name),
    el('p', { class: 'today-effect', text: i.before === null ? `Expected ${when}: ${say(i.after)}, from no answers at all.` : say(i.before) === say(i.after) ? `Expected ${when}: up a little, staying ${say(i.after)}.` : `Expected ${when}: ${say(i.before)}, rising to ${say(i.after)}.` }),
    el('p', { class: 'today-why', text: i.why }))));
  card.append(list, el('div', { class: 'q-actions' },
    el('button', { class: 'btn primary', type: 'button', id: 'land-start', onClick: () => goRevise(s.items.map((i) => i.concept_id), true) }, `Start, about ${Math.round(s.used)} minutes`),
    end > now ? el('button', { class: 'btn ghost', type: 'button', id: 'land-plan', 'aria-pressed': 'false', onClick: () => setPlan(!atlas.plan) }, 'See the difference it makes') : null));
  card.append(el('details', { class: 'reveal-answer how' }, el('summary', { text: 'How these were chosen' }),
    el('p', { text: `For every topic the model works out expected recall ${when} twice: left alone, and after one question today with the explanation read, averaged over getting it right and wrong. The gap is what the topic is worth. A multiple-choice question is taken as 3 minutes with reading, a written one as 4½. The list is the combination that fits in fifteen minutes and adds up to the most.` }),
    el('p', { text: 'It is not always the weakest topic. Something nearly gone may need several visits before one shows; something about to slip can be caught in one. Anything answered in the last twelve hours is left to rest.' }),
    s.note ? el('p', { text: s.note }) : null));
  return card;
}
function setPlan(on, quiet) {
  if (atlas.plan === on) return;
  atlas.plan = on; const b = $('land-plan'); if (b) { b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'Show it without them' : 'See the difference it makes'; }
  if (quiet) return;
  stopPlay(); stopGlide(); goToTime(atlas.data.end); atlas.rate = 1.8;
  (atlas.mode === 'list' ? $('land-list') : $('land')).scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' });
}
function goRevise(ids, each) { startSession({ concepts: ids, size: 2, each, from: 'land' }); showScreen('quiz'); window.scrollTo({ top: 0 }); }

function keyCard() {
  const row = (k, v) => [el('dt', { text: k }), el('dd', { text: v })];
  return el('div', { class: 'card land-key' }, el('p', { class: 'eyebrow', text: 'How to read the land' }),
    el('dl', {}, ...row('Height', 'How likely you are to recall a topic. The waterline is about 40%. Green, with its trees and birds, begins about 70%. Lines are 10% apart.'),
      ...row('Mist', 'How unsure that estimate is. It thins as you answer more.'),
      ...row('Gullies', 'How much has worn away since you last answered on it.'),
      ...row('Position', 'Topics whose notes share the same words lie close, and near ones are joined by a ridge. Nothing moves when you come back.'),
      ...row('Sun and moon', 'Sunlight is what happened. Moonlight is an estimate of what would happen if you did nothing more.'),
      ...row('Dashed line', "Where the shore was: today's when you look ahead, the last visit's when you return.")),
    el('p', { class: 'muted small', text: 'The finer shape of each hill is only there so you can recognise it. This is an estimate of memory, not of your grade.' }),
    isGuest() && atlas.data.start ? el('p', { class: 'demo-sample', text: 'Demo account: the first six weeks here are made up. Your own answers add to them.' }) : null);
}

/* ============================ LIST ============================ */
function paintList(vals) {
  const d = atlas.data, list = $('land-list'); if (!list) return;
  const open = document.activeElement && list.contains(document.activeElement) ? [document.activeElement.closest('li').dataset.id, document.activeElement.className] : null;
  const rows = d.concepts.map((c, i) => ({ c, e: vals[i], end: estimateAt(c, d.end) })).sort((a, b) => (a.end ? a.end.mean : 2) - (b.end ? b.end.mean : 2) || a.c.name.localeCompare(b.c.name));
  list.innerHTML = '';
  rows.forEach(({ c, e, end }) => {
    const lv = levelOf(e), rank = d.session.items.findIndex((i) => i.concept_id === c.id), t = e && rangeText(e.planned ? { mean: e.mean, low: e.mean, high: e.mean } : e), near = neighbours(c);
    const bar = el('div', { class: 'range', 'aria-hidden': 'true' }, el('span', { class: 'shore', style: `left:${LAND.SEA * 100}%` }));
    if (e && !e.planned) bar.append(el('span', { class: 'band', style: `left:${e.low * 100}%;width:${Math.max(1.5, (e.high - e.low) * 100)}%` }));
    if (e) bar.append(el('span', { class: 'mark-dot', style: `left:${e.mean * 100}%` }));
    list.appendChild(el('li', { class: `land-row ${lv}`, 'data-id': c.id },
      el('div', { class: 'outlook-top' }, el('span', { class: 'outlook-name' }, rank >= 0 ? el('span', { class: 'rank', title: 'In your fifteen minutes' }, String(rank + 1)) : null, c.name, c.week ? el('span', { class: 'atlas-week', text: `\u00a0W${c.week}` }) : null), el('span', { class: `chip ${lv}`, text: LEVELS[lv] })), bar,
      el('div', { class: 'outlook-foot' }, el('span', {}, el('b', { text: t ? cap(t.main) : 'No answers yet' }), t && !e.planned ? t.range : t ? ' with the fifteen minutes' : ''), el('span', { text: evidence(c) })),
      el('p', { class: 'muted small', text: [c.recall_now && end && d.end > d.now ? `Now ${say(c.recall_now.mean)}, ${endName()} ${say(end.mean)} if left alone.` : '', near.length ? `Next to ${names(near.map((n) => n.name))}.` : ''].filter(Boolean).join(' ') }),
      el('div', { class: 'q-actions' }, el('button', { class: 'btn ghost sm read', type: 'button', onClick: (ev) => openSheet(c.id, ev.currentTarget) }, 'Read the passage'), el('button', { class: 'btn ghost sm revise', type: 'button', onClick: () => goRevise([c.id]) }, 'Revise'))));
  });
  list.querySelectorAll('.land-row').forEach((li) => { li.querySelectorAll('.btn').forEach((b) => b.setAttribute('aria-label', `${b.textContent}: ${d.concepts.find((c) => c.id === li.dataset.id).name}`)); });
  if (open) { const b = [...list.children].find((li) => li.dataset.id === open[0]); const f = b && b.getElementsByClassName(open[1])[0]; if (f) f.focus({ preventScroll: true }); }
}
function evidence(c) {
  if (!c.answers) return 'Never answered';
  const last = c.events.at(-1);
  const days = Math.floor((atlas.data.now - last[0]) / DAY), when = days <= 0 ? 'less than a day ago' : days === 1 ? 'a day ago' : `${days} days ago`; // counted as the plan counts them
  return `${c.correct} of ${plural(c.answers, 'answer')} right, last ${when}${c.evidence === 'thin' ? ' · little data' : ''}`;
}
function neighbours(c) {
  const d = atlas.data;
  return d.links.filter((l) => l.a === c.id || l.b === c.id).sort((a, b) => b.strength - a.strength).slice(0, 3)
    .map((l) => ({ ...d.concepts.find((x) => x.id === (l.a === c.id ? l.b : l.a)), terms: l.terms }));
}

/* ============================ TOPIC SHEET ============================ */
let sheetFrom = null;
function closeSheet(quiet) {
  const s = $('land-sheet'); if (!s) return;
  s.remove(); atlas.picked = null; document.body.classList.remove('sheet-open');
  if (quiet) return;
  refresh(); atlas.steer = false; frameStage(); if (atlas.view) atlas.view.fly(1.25, 0.03);
  const back = sheetFrom && sheetFrom.isConnected ? sheetFrom : null; if (back) back.focus({ preventScroll: true });
}
async function openSheet(id, from) {
  const again = atlas.picked === id && $('land-sheet');
  if (again) { closeSheet(); return; }
  const d = atlas.data, c = d.concepts.find((x) => x.id === id), old = $('land-sheet'); if (old) old.remove();
  if (!from || !from.closest('#land-sheet')) sheetFrom = from; stopPlay(); atlas.picked = id;
  const now = c.recall_now, end = estimateAt(c, d.end), item = planItem(id), lv = levelOf(now), near = neighbours(c), n = now && rangeText(now);
  const lead = !now ? 'You have not answered on this yet, so there is no estimate, only mist.'
    : `${cap(n.main)} now${n.range}.${d.end > d.now ? ` Left alone, ${say(end.mean)} ${dated() ? 'on exam day' : 'in two weeks'}.` : ''}`;
  const tone = !now ? '' : lv === 'under' ? 'Under water is not gone. It comes back faster than it was first learned.' : end.mean < LAND.SEA ? 'This shore is sinking. One visit now goes a long way.' : lv === 'high' ? 'This is holding.' : '';
  const notes = el('div', { class: 'land-notes' }, el('p', { class: 'muted small', text: 'Finding the passage in your notes…' }));
  const sheet = el('aside', { class: 'land-sheet', id: 'land-sheet', role: 'dialog', 'aria-labelledby': 'sheet-name' },
    el('button', { class: 'icon-btn sheet-close', type: 'button', 'aria-label': 'Close', onClick: () => closeSheet() }, '×'),
    el('p', { class: 'eyebrow', text: [c.week ? `Week ${c.week}` : '', LEVELS[lv]].filter(Boolean).join(' · ') }),
    el('h3', { class: 'card-title', id: 'sheet-name', tabindex: '-1', text: c.name }),
    el('p', { class: 'sheet-lead', text: lead }), tone ? el('p', { class: 'muted sheet-tone', text: tone }) : null,
    c.track.length ? curve(c) : null,
    el('p', { class: 'muted small', text: c.answers ? `${evidence(c)}. ${mistOf(now) > 0.4 ? 'The mist is thick here: a few more answers would clear it.' : ''}` : 'One question is enough to raise some land.' }),
    el('div', { class: 'q-actions' }, el('button', { class: 'btn primary', type: 'button', id: 'sheet-revise', onClick: () => goRevise([id]) }, 'Revise this, 2 questions'),
      item && d.session.items.length > 1 ? el('button', { class: 'btn ghost', type: 'button', onClick: () => goRevise(d.session.items.map((i) => i.concept_id), true) }, 'Do all fifteen minutes') : null),
    notes,
    near.length ? el('div', { class: 'sheet-near' }, el('p', { class: 'past-head', text: 'Nearby, because your notes use the same words' }),
      el('ul', {}, ...near.map((m) => el('li', {}, el('button', { class: 'linkish', type: 'button', onClick: (e) => openSheet(m.id, e.currentTarget) }, m.name), m.terms.length ? el('span', { class: 'muted small', text: ` ${m.terms.join(', ')}` }) : null)))) : null);
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeSheet(); } });
  (atlas.mode === 'list' || atlas.glFailed || window.innerWidth < 760 ? document.body : $('land')).appendChild(sheet); document.body.classList.add('sheet-open');
  if (atlas.reward) { atlas.reward = null; if (atlas.view) atlas.view.rises = []; atlas.rate = 3; }
  refresh(); atlas.steer = false; frameStage(); if (atlas.view) atlas.view.fly(1.5, old ? 0.16 : 0.07);
  if (window.innerWidth < 760 && atlas.mode === 'land' && atlas.view) window.scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' });
  $('sheet-name').focus({ preventScroll: true });
  try {
    const p = await api(`/api/landscape/passages?concept=${id}&module=${encodeURIComponent(state.module)}`);
    if (!sheet.isConnected) return;
    notes.innerHTML = '';
    if (!p.passages.length) { notes.appendChild(el('p', { class: 'muted small', text: 'No passage is linked to this topic.' })); return; }
    const [first, ...rest] = p.passages;
    notes.appendChild(passage(first, true));
    if (rest.length) notes.appendChild(el('details', { class: 'reveal-answer' }, el('summary', { text: `${plural(rest.length, 'more passage')} on this` }), ...rest.map((r) => passage(r))));
    renderMath(notes);
  } catch (e) { if (sheet.isConnected) { notes.innerHTML = ''; notes.appendChild(el('p', { class: 'muted small', text: e.message })); } }
}
/** Notes as written, minus the Markdown marks. */
function passage(p, lead) {
  const parts = p.text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean).map((s) => { const h = s.match(/^#{1,6}\s+(.*)$/s); return h ? el('p', { class: 'note-head', text: h[1] }) : el('p', { text: s.replace(/\*\*([^*]+)\*\*/g, '$1') }); });
  return el('div', { class: 'why-panel compact' }, el('div', { class: 'cite' }, el('div', { class: 'lbl', text: lead && p.missed ? 'From your notes, the part you last missed' : 'From your notes' }),
    el('div', { class: 'loc', text: [p.week ? `Week ${p.week}` : '', p.source].filter(Boolean).join(' · ') }), el('div', { class: 'note-text' }, ...parts)));
}
/** One topic through time: solid for what happened, dashed for the estimate, a line for the water. */
function curve(c) {
  const d = atlas.data, s = timeScale(), W = 320, H = 84, y = (r) => (H - 6 - r * (H - 12)).toFixed(1), x = (t) => (s.to(t) * W).toFixed(1);
  const line = (pts) => pts.map(([t, m], i) => `${i ? 'L' : 'M'}${x(t)} ${y(m)}`).join(''), past = c.track.filter((p) => p[0] <= d.now), nowE = estimateAt(c, d.now), ahead = [[d.now, nowE.mean, nowE.low, nowE.high], ...c.track.filter((p) => p[0] > d.now)];
  const band = [...past, ...ahead], area = `${band.map((p, i) => `${i ? 'L' : 'M'}${x(p[0])} ${y(p[3])}`).join('')}${[...band].reverse().map((p) => `L${x(p[0])} ${y(p[2])}`).join('')}Z`;
  const wrap = el('div', { class: 'sheet-curve' });
  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Estimated recall from the first answer to ${endName()}, now ${say(nowE.mean)}"><path class="sea" d="M0 ${y(LAND.SEA)}H${W}V${H}H0Z"/><path class="band" d="${area}"/><path class="was" d="${line(past)}"/><path class="will" d="${line(ahead)}"/><line class="today" x1="${x(d.now)}" x2="${x(d.now)}" y1="0" y2="${H}"/>${c.events.map(([t, ok]) => `<circle class="${ok ? 'hit' : 'miss'}" cx="${x(t)}" cy="${y(estimateAt(c, t).mean)}" r="3"/>`).join('')}</svg>`;
  return wrap;
}

/* ============================ ON THE DESK ============================ */
/** A still picture of the land as it is now. Draws once; the way in is the button beside it. */
function landPreview(d, extra) {
  const canvas = el('canvas', { 'aria-hidden': 'true' }), dry = d.concepts.filter((c) => c.recall_now && c.recall_now.mean >= LAND.SEA).length;
  const card = el('div', { class: 'card desk-land' }, canvas, extra,
    el('div', { class: 'desk-land-text' }, el('p', { class: 'eyebrow', text: 'What you remember' }), el('p', { class: 'nxt-name', text: d.start ? `${dry} of ${d.concepts.length} topics above water` : 'An uncharted sea' }),
      el('button', { class: 'btn ghost desk-land-go', type: 'button', onClick: () => morph(() => showScreen('progress')) }, d.start ? 'See your landscape' : 'See the map')));
  requestAnimationFrame(() => {
    if (!canvas.isConnected) return;
    try {
      const now = d.concepts.map((c) => c.recall_now);
      const field = groundFor(d), view = new LandView(canvas, { still: true });
      const h = now.map((e) => (e ? e.mean : NO_LAND));
      field.shape(h, h, now.map(mistOf), d.concepts.map((c, i) => (now[i] ? wearOf(c, d.now, h[i]) : 0)));
      view.setField(field); view.dark = document.documentElement.dataset.theme !== 'light'; view.cam.pitch = view.goal.pitch = 0.44;
      view.inset = canvas.clientWidth > 560 ? { left: 0.36, right: 0.03, top: 0.16, bottom: 0.05 } : { left: 0.03, right: 0.03, top: 0.34, bottom: 0.26 };
      view.render(); const still = new Image(); still.alt = ''; still.src = canvas.toDataURL('image/jpeg', 0.92); still.onload = () => { canvas.replaceWith(still); view.destroy(); };
    } catch (e) { canvas.remove(); card.classList.add('plain'); }
  });
  return card;
}
