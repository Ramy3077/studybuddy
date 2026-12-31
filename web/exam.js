'use strict';
/* Exam readiness, timed mock exam and debrief. Loaded before app.js; uses its
   helpers ($, el, api, state, toast, renderMath) only once the page is running. */

const OUTLOOK = { likely: 'Likely', unsure: 'Unsure', unlikely: 'Unlikely', unknown: 'No data yet' };
const PAPER_SIZES = [[6, 'Short'], [12, 'Standard'], [20, 'Long']];
const paper = { data: null, at: 0, left: 0, perfAt: 0, wallAt: 0, syncing: false, timer: null, saves: new Map(), saving: null, submitting: false, warned: false };

/* ---- dates and numbers ---- */
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function niceDate(iso) {
  return new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
/** Whole steps of 5%: the model is not more precise than that. */
function pct5(p) { return Math.round(p * 20) * 5; }
function rangeText(e) {
  const m = pct5(e.mean);
  return { main: m <= 5 ? 'under 10%' : m >= 95 ? 'over 90%' : `about ${m}%`, range: pct5(e.high) <= 5 ? '' : `, could be ${pct5(e.low)}–${pct5(e.high)}%` };
}
function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function plural(n, one, many) { return `${n} ${n === 1 ? one : many || one + 's'}`; }

/* ---- data ---- */
function fetchReadiness() { return api(`/api/readiness?module=${encodeURIComponent(state.module)}&today=${localToday()}`); }

/** The exam date used to live only in this browser; hand it to the server once. */
async function migrateLocalExamDate(r) {
  const old = state.settings.exam;
  if (!old) return r;
  state.settings.exam = ''; saveSettingsObj();
  if (r.exam_date || old < localToday()) return r;
  try { await saveExamDate(old); return await fetchReadiness(); } catch { return r; }
}
function saveExamDate(date) {
  return api('/api/exam-date', { method: 'PUT', body: JSON.stringify({ exam_date: date, module: state.module, today: localToday() }) });
}

/* ============================ OVERVIEW ============================ */
async function loadExam() {
  if (paper.data && paper.data.state !== 'submitted') { showPaper(); return; }
  stopTimer(); paper.data = null;
  const body = $('exam-body'); body.className = 'exam-body';
  $('exam-head').hidden = false;
  body.innerHTML = skeletonList(4);
  try {
    if (!(await ensureEnrolled())) { body.innerHTML = ''; body.appendChild(enrolCard(loadExam)); return; }
    const q = `?module=${encodeURIComponent(state.module)}`;
    const [ready, mock] = await Promise.all([fetchReadiness().then(migrateLocalExamDate), api('/api/mock' + q)]);
    if (!ready.concepts.length) { body.innerHTML = emptyState('No questions yet', 'This module has no questions to revise from yet.'); return; }
    body.innerHTML = ''; body.className = 'exam-body plan';
    body.append(dateCard(ready), todayCard(ready), mockCard(mock, ready), outlookCard(ready));
    renderMath(body);
  } catch (e) { body.innerHTML = errorState(e.message); }
}
function enrolCard(after) {
  return el('div', { class: 'card enroll-card' },
    el('h2', { class: 'card-title', text: 'Not enrolled yet' }),
    el('p', { class: 'muted', text: `Enrol in ${moduleName()} to plan for its exam.` }),
    el('button', { class: 'btn primary', onClick: async (e) => { e.target.disabled = true; try { await enrol(); after(); } catch (err) { toast(err.message); e.target.disabled = false; } } }, `Enrol in ${moduleName()}`));
}

function dateCard(r) {
  const has = r.status !== 'none';
  const input = el('input', { type: 'date', id: 'exam-date', min: localToday(), value: r.exam_date || '', 'aria-label': 'Exam date' });
  input.addEventListener('change', async () => {
    if (!input.value || input.value < localToday()) return; // half-typed years arrive as 0002, 0020...
    try { await saveExamDate(input.value); toast('Exam date saved', 'ok'); loadExam(); } catch (e) { toast(e.message); input.value = r.exam_date || ''; }
  });
  input.addEventListener('blur', () => {
    if (input.value && input.value < localToday()) { toast('That date has passed. Pick today or later.'); input.value = r.exam_date || ''; }
  });
  const title = { none: 'When is your exam?', past: 'That exam date has passed', today: 'Exam day' }[r.status]
    || (r.days_left === 1 ? '1 day to go' : `${r.days_left} days to go`);
  const sub = { none: 'Set the date to see what you are likely to remember on the day.', past: 'Set the next one to get a new forecast.', today: 'A quick look at anything shaky, then trust what you know.' }[r.status]
    || niceDate(r.exam_date);
  return el('div', { class: 'card exam-date-card wide' },
    el('div', {}, el('h3', { class: 'exam-days display', text: title }), el('p', { class: 'muted', text: sub }),
      isGuest() && has ? el('p', { class: 'demo-sample', text: 'Sample date for the demo. Change it to your own.' }) : null),
    el('div', { class: 'exam-date-edit' }, el('label', { class: 'field' }, el('span', { text: 'Exam date' }), input),
      has ? el('button', { class: 'linkish small', onClick: async () => { try { await api(`/api/exam-date?module=${encodeURIComponent(state.module)}`, { method: 'DELETE' }); loadExam(); } catch (e) { toast(e.message); } } }, 'Clear date') : null));
}

function todayCard(r) {
  const card = el('div', { class: 'card' }, el('p', { class: 'eyebrow', text: 'Revise today' }));
  if (!r.today.length) {
    const n = r.next_due_in_days;
    if (r.status === 'today') { card.append(el('h3', { class: 'card-title', text: 'Nothing more for today' }), el('p', { class: 'muted', text: 'You have been over what was due. Trust what you know.' })); return card; }
    card.append(el('h3', { class: 'card-title', text: 'Nothing is due today' }),
      el('p', { class: 'muted', text: n == null ? 'Everything should hold until the exam.' : `Leaving a gap helps it stick. Next topic due ${n === 1 ? 'tomorrow' : `in ${n} days`}.` }));
    return card;
  }
  const list = el('ol', { class: 'today-list' });
  r.today.forEach((t) => list.appendChild(el('li', {},
    el('div', { class: 'today-name' }, t.name, t.week ? el('span', { class: 'atlas-week', text: `\u00a0W${t.week}` }) : null),
    el('p', { class: 'today-why', text: t.why }),
    t.effect ? el('p', { class: 'today-effect', text: t.effect }) : null)));
  card.append(list,
    el('button', { class: 'btn primary', id: 'revise-today', onClick: () => reviseConcepts(r.today.map((t) => t.concept_id)) }, r.today.length === 1 ? 'Revise this topic' : `Revise these ${r.today.length} topics`));
  if (r.also_due) card.appendChild(el('p', { class: 'muted small', text: `${plural(r.also_due, 'more topic is', 'more topics are')} due. These come first because revising them helps most.` }));
  return card;
}
function reviseConcepts(ids) {
  startSession({ concepts: ids, size: Math.min(10, ids.length * 2) });
  showScreen('quiz');
}

function outlookCard(r) {
  const dated = r.status === 'upcoming' || r.status === 'today';
  const val = (c) => (dated ? c.recall_exam : c.recall_now);
  const rows = [...r.concepts].sort((a, b) => (val(a) ? val(a).mean : 2) - (val(b) ? val(b).mean : 2));
  const counts = ['likely', 'unsure', 'unlikely', 'unknown'].map((k) => [k, r.concepts.filter((c) => c.outlook === k).length]).filter(([, n]) => n);
  const card = el('div', { class: 'card wide' },
    el('p', { class: 'eyebrow', text: 'Topic by topic' }),
    el('h3', { class: 'card-title', text: dated && r.days_left > 0 ? 'What you would remember on exam day' : 'What you would remember right now' }),
    el('p', { class: 'muted small', text: `${dated && r.days_left > 0 ? 'If you did no more revision from today. ' : ''}The mark is the best estimate, the band is the likely range. A wide band means there is little to go on.` }),
    el('p', { class: 'outlook-counts' }, ...counts.map(([k, n]) => el('span', { class: `chip ${k}`, text: `${n} ${OUTLOOK[k].toLowerCase()}` }))));
  const list = el('ul', { class: 'outlook' });
  rows.forEach((c) => list.appendChild(outlookRow(c, val(c), r)));
  card.appendChild(list);

  const how = el('details', { class: 'reveal-answer how' }, el('summary', { text: 'How this is worked out' }),
    el('p', { text: 'Each topic has a half-life: how long until you would forget half of it. Right answers after a gap make it longer, wrong ones make it shorter. We try many possible half-lives, keep the ones that fit your answers, and show the spread. Multiple-choice answers count for less because one in four guesses is right.' }),
    el('p', { text: 'It only knows about answers you give here. Revision elsewhere, sleep and exam nerves are invisible to it.' }));
  if (r.check) how.appendChild(el('p', { text: `Check against your own answers: over ${r.check.answers} so far it expected about ${r.check.expected_correct} right, and you got ${r.check.actual_correct}.${isGuest() ? ' (Includes the demo sample.)' : ''}` }));
  card.append(how, el('p', { class: 'muted small not-grade', text: 'This estimates memory, topic by topic. It is not a prediction of your grade.' }));
  return card;
}
function outlookRow(c, e, r) {
  const t = e && rangeText(e);
  const evidence = c.evidence === 'none' ? 'No answers yet'
    : `${c.correct} of ${plural(c.answers, 'answer')} right${c.evidence === 'thin' ? ' · rough guess, little data' : ''}`;
  const due = r.status === 'today' && c.due_in_days ? 'just revised' : c.due_in_days === 0 ? 'due today' : c.due_in_days === 1 ? 'due tomorrow' : c.due_in_days ? `due in ${c.due_in_days} days` : r.status === 'none' || r.status === 'past' ? '' : 'should hold until the exam';
  const track = el('div', { class: 'range', 'aria-hidden': 'true' });
  if (e) track.append(
    el('span', { class: 'band', style: `left:${e.low * 100}%;width:${Math.max(1.5, (e.high - e.low) * 100)}%` }),
    el('span', { class: 'mark-dot', style: `left:${e.mean * 100}%` }));
  return el('li', { class: `outlook-row ${c.outlook}` },
    el('div', { class: 'outlook-top' },
      el('span', { class: 'outlook-name' }, c.name, c.week ? el('span', { class: 'atlas-week', text: `\u00a0W${c.week}` }) : null),
      el('span', { class: `chip ${c.outlook}`, text: OUTLOOK[c.outlook] })),
    track,
    el('div', { class: 'outlook-foot' },
      el('span', {}, t ? el('b', { text: t.main }) : el('b', { text: 'Nothing to forecast from' }), t ? t.range : ''),
      el('span', { text: [evidence, due].filter(Boolean).join(' · ') })));
}

/* ============================ MOCK: START ============================ */
function mockCard(mock) {
  const card = el('div', { class: 'card' }, el('p', { class: 'eyebrow', text: 'Mock exam' }));
  if (mock.open) {
    card.append(el('h3', { class: 'card-title', text: 'You have a paper open' }),
      el('p', { class: 'muted', text: 'The clock keeps running while you are away. Your saved answers are safe.' }),
      el('div', { class: 'q-actions' },
        el('button', { class: 'btn primary', id: 'mock-resume', onClick: () => openPaper(() => api(`/api/mock/${mock.open}`)) }, 'Go back to it'),
        el('button', { class: 'btn ghost', onClick: async () => { try { await api(`/api/mock/${mock.open}`, { method: 'DELETE' }); toast('Paper discarded', 'ok'); loadExam(); } catch (e) { toast(e.message); } } }, 'Discard')));
  } else {
    let size = PAPER_SIZES[0][0];
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Paper length' });
    PAPER_SIZES.forEach(([n, label]) => seg.appendChild(el('button', { class: 'seg-btn' + (n === size ? ' active' : ''), 'aria-pressed': String(n === size), onClick: (e) => {
      size = n; [...seg.children].forEach((b) => { b.classList.toggle('active', b === e.currentTarget); b.setAttribute('aria-pressed', String(b === e.currentTarget)); });
    } }, `${label} · ${n}`)));
    card.append(el('h3', { class: 'card-title', text: 'Sit a timed paper' }),
      el('p', { class: 'muted', text: 'Questions from across the module, no hints until you hand in. You get 1½ minutes per multiple-choice question and 3 per written answer. Then every miss is explained with the passage from your notes.' }),
      el('div', { class: 'mock-start' }, seg, el('button', { class: 'btn primary', id: 'mock-start', onClick: async (e) => {
        const btn = e.currentTarget; btn.disabled = true;
        await openPaper(() => api('/api/mock', { method: 'POST', body: JSON.stringify({ count: size, module: state.module }) }));
        btn.disabled = false;
      } }, 'Start the clock')));
  }
  if (mock.past.length) {
    const ul = el('ul', { class: 'past-papers' });
    mock.past.forEach((p) => ul.appendChild(el('li', {}, el('button', { class: 'past-paper', onClick: () => openPaper(() => api(`/api/mock/${p.id}`)) },
      el('span', { text: new Date(p.submitted_at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }),
      el('b', { text: `${p.correct} of ${p.total} correct` }), el('span', { class: 'go', text: 'Debrief →' })))));
    card.append(el('p', { class: 'past-head', text: 'Past papers' }), ul);
  }
  return card;
}

/* ============================ MOCK: PAPER ============================ */
async function openPaper(get) {
  try {
    const p = await get();
    paper.data = p; paper.at = 0; paper.saves.clear(); paper.submitting = false; paper.warned = false;
    if (p.state === 'submitted') { showDebrief(p); return; }
    setClock(p.remaining_ms);
    showPaper();
    if (p.state === 'time_up') handIn();
  } catch (e) { toast(e.message); }
}
function stopTimer() { clearInterval(paper.timer); paper.timer = null; }

/* The server's clock decides. Count down on the monotonic clock, which ignores
   changes to the device's time, and ask the server again when the two disagree:
   the time was changed, or the device slept and the monotonic clock stopped. */
function setClock(ms) { paper.left = ms; paper.perfAt = performance.now(); paper.wallAt = Date.now(); }
function timeLeft() { return paper.left - (performance.now() - paper.perfAt); }
function clocksDisagree() { return Math.abs((Date.now() - paper.wallAt) - (performance.now() - paper.perfAt)) > 2000; }
async function syncClock() {
  if (paper.syncing || !paper.data) return;
  paper.syncing = true;
  const id = paper.data.id;
  try {
    const p = await api(`/api/mock/${id}`);
    if (!paper.data || paper.data.id !== id || paper.submitting) return;
    if (p.state === 'submitted') { closedElsewhere(); return; }
    setClock(p.remaining_ms);
  } catch (e) { if (e.status === 404 && paper.data && paper.data.id === id) closedElsewhere(); /* otherwise offline: the next tick asks again */ } finally { paper.syncing = false; }
}
/** Handed in or discarded from another tab or device: show what the server has. */
async function closedElsewhere() {
  const id = paper.data.id;
  stopTimer(); clearTimeout(saveTimer); paper.saves.clear(); paper.data = null;
  if ($('screen-exam').hidden) return;
  try { const p = await api(`/api/mock/${id}`); toast('This paper was already handed in.'); await openPaper(() => p); } catch { toast('This paper is no longer open.'); loadExam(); }
}

function showPaper() {
  $('exam-head').hidden = true;
  const p = paper.data;
  const body = $('exam-body'); body.innerHTML = ''; body.className = 'exam-body sheet';
  const pips = el('div', { class: 'pips', id: 'pips', role: 'group', 'aria-label': 'Questions' });
  p.items.forEach((it, i) => pips.appendChild(el('button', { class: 'pip', onClick: () => goTo(i) }, String(i + 1))));
  body.appendChild(el('article', { class: 'card quiz-card paper' },
    el('header', { class: 'paper-bar' },
      el('div', {}, el('p', { class: 'eyebrow', text: 'Mock exam' }), el('p', { class: 'paper-count', id: 'paper-count' })),
      el('div', { class: 'paper-clock', id: 'paper-clock', role: 'timer' })),
    pips,
    el('div', { id: 'paper-q' }),
    el('p', { class: 'save-state', id: 'save-state', role: 'status' }),
    el('div', { class: 'paper-actions' },
      el('button', { class: 'btn ghost', id: 'paper-prev', onClick: () => goTo(paper.at - 1) }, '← Back'),
      el('button', { class: 'btn primary', id: 'paper-next', onClick: () => goTo(paper.at + 1) }, 'Next →'),
      el('button', { class: 'btn amber-ghost', id: 'paper-handin', onClick: askHandIn }, 'Hand in')),
    el('div', { class: 'handin', id: 'handin', hidden: true })));
  body.appendChild(el('p', { class: 'sr-only', id: 'paper-announce', 'aria-live': 'assertive' }));
  goTo(paper.at);
  window.scrollTo({ top: 0 });
  stopTimer(); tick(); paper.timer = setInterval(tick, 250);
}
function tick() {
  if (clocksDisagree()) syncClock();
  const left = timeLeft();
  const c = $('paper-clock');
  if (c) { c.textContent = clock(left); c.classList.toggle('low', left < 60_000); }
  if (left < 60_000 && !paper.warned && $('paper-announce')) { paper.warned = true; $('paper-announce').textContent = 'One minute left.'; }
  if (left <= 0) { stopTimer(); if (!paper.submitting) { toast('Time is up. Handing in your paper.', 'ok'); handIn(); } }
}
function goTo(i) {
  const p = paper.data;
  if (i < 0 || i >= p.items.length) return;
  paper.at = i;
  const it = p.items[i];
  const box = $('paper-q'); box.innerHTML = '';
  box.appendChild(el('h2', { class: 'q-text', text: `${it.position}. ${it.question}` }));
  const form = el('form', { class: 'q-form', onSubmit: (e) => e.preventDefault() });
  if (it.type === 'mcq') {
    it.options.forEach((opt, n) => {
      const input = el('input', { type: 'radio', name: 'paper-opt', value: String(n) });
      const lab = el('label', { class: 'opt' + (it.answer === opt ? ' selected' : '') }, input, el('span', { class: 'key', text: 'ABCD'[n] || String(n + 1) }), el('span', { class: 'txt', text: opt }));
      input.checked = it.answer === opt;
      input.addEventListener('change', () => {
        form.querySelectorAll('.opt').forEach((o) => o.classList.toggle('selected', o === lab));
        setAnswer(it, opt, 0);
      });
      form.appendChild(lab);
    });
  } else {
    const ta = el('textarea', { placeholder: 'Write your answer…', 'aria-label': 'Your answer', maxlength: '4000' });
    ta.value = it.answer;
    ta.addEventListener('input', () => setAnswer(it, ta.value, 700));
    form.appendChild(ta);
  }
  box.appendChild(form);
  renderMath(box);
  $('handin').hidden = true;
  $('paper-prev').disabled = i === 0;
  $('paper-next').disabled = i === p.items.length - 1;
  paintPips();
}
function paintPips() {
  const items = paper.data.items;
  const done = items.filter((x) => x.answer.trim()).length;
  $('paper-count').textContent = `${done} of ${items.length} answered`;
  [...$('pips').children].forEach((b, n) => {
    b.className = 'pip' + (items[n].answer.trim() ? ' done' : '') + (n === paper.at ? ' cur' : '');
    b.setAttribute('aria-label', `Question ${n + 1}, ${items[n].answer.trim() ? 'answered' : 'not answered'}`);
    b.setAttribute('aria-current', n === paper.at ? 'true' : 'false');
  });
}

/* Autosave: the newest text per question waits in `saves` until the server has it. */
let saveTimer = null;
function setAnswer(it, answer, delay) {
  it.answer = answer;
  paper.saves.set(it.position, answer);
  $('save-state').textContent = 'Saving…';
  paintPips();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flushSaves().catch(() => {}), delay);
}
function flushSaves() {
  if (paper.saving) return paper.saving.catch(() => {}).then(() => (paper.saves.size ? flushSaves() : undefined));
  if (!paper.saves.size) return Promise.resolve();
  const id = paper.data.id;
  paper.saving = (async () => {
    for (const [pos, answer] of [...paper.saves]) {
      await api(`/api/mock/${id}/answers/${pos}`, { method: 'PUT', body: JSON.stringify({ answer }) });
      if (paper.saves.get(pos) === answer) paper.saves.delete(pos); // unless it changed meanwhile
    }
    if ($('save-state')) $('save-state').textContent = paper.saves.size ? 'Saving…' : 'Saved';
  })().catch((e) => {
    clearTimeout(saveTimer);
    if (e.status === 409 || e.status === 404) { // time is up, or the paper is closed: retrying can not help
      if (!paper.submitting && paper.data && paper.data.id === id) syncClock();
      throw e;
    }
    if ($('save-state')) $('save-state').textContent = 'Not saved yet. Trying again…';
    saveTimer = setTimeout(() => { if (paper.data && !paper.submitting && paper.data.state !== 'submitted') flushSaves().catch(() => {}); }, 3000);
    throw e;
  }).finally(() => { paper.saving = null; });
  return paper.saving;
}

function askHandIn() {
  const blank = paper.data.items.filter((x) => !x.answer.trim()).length;
  const box = $('handin'); box.innerHTML = ''; box.hidden = false;
  box.append(el('p', { text: blank ? `${plural(blank, 'question is', 'questions are')} still blank. Hand in anyway?` : 'Hand in your paper?' }),
    el('div', { class: 'q-actions' },
      el('button', { class: 'btn primary', id: 'handin-yes', onClick: handIn }, 'Yes, hand in'),
      el('button', { class: 'btn ghost', onClick: () => { box.hidden = true; } }, 'Keep going')));
  $('handin-yes').focus();
}
async function handIn() {
  if (paper.submitting) return;
  paper.submitting = true;
  const id = paper.data.id;
  document.querySelectorAll('.paper button, .paper input, .paper textarea').forEach((n) => { n.disabled = true; });
  if ($('save-state')) $('save-state').textContent = 'Handing in and marking…';
  try {
    clearTimeout(saveTimer);
    const timeUp = timeLeft() <= 0;
    // Before the bell, never hand in a paper with an answer the server does not have.
    try { await flushSaves(); } catch (e) { if (!timeUp && e.status !== 409) throw e; }
    const d = await api(`/api/mock/${id}/submit`, { method: 'POST', body: '{}' });
    stopTimer(); paper.data = d;
    if (!$('screen-exam').hidden) showDebrief(d);
    else toast('Your mock exam has been marked. See the Exam page.', 'ok');
  } catch (e) {
    paper.submitting = false;
    if (e.status === 404 && paper.data) { closedElsewhere(); return; }
    toast(`Could not hand in: ${e.message}`);
    if (!state.token || !paper.data) return;
    if (!$('screen-exam').hidden) {
      showPaper(); stopTimer();
      if (timeLeft() > 0) paper.timer = setInterval(tick, 250);
      askHandIn();
    }
  }
}

/* ============================ DEBRIEF ============================ */
function showDebrief(d) {
  stopTimer();
  $('exam-head').hidden = true;
  const body = $('exam-body'); body.innerHTML = ''; body.className = 'exam-body sheet';
  const missed = d.items.filter((i) => i.outcome !== 'correct');
  const right = d.items.filter((i) => i.outcome === 'correct');
  const missedConcepts = [...new Set(missed.map((i) => i.concept_id))];

  const topics = el('ul', { class: 'topic-scores' });
  d.concepts.forEach((c) => topics.appendChild(el('li', {}, el('span', { text: c.name }), el('b', { text: `${c.correct}/${c.total}` }))));

  body.appendChild(el('div', { class: 'card debrief-head' },
    el('p', { class: 'eyebrow', text: 'Debrief' }),
    el('h2', { class: 'display screen-title', id: 'debrief-score', tabindex: '-1', text: `${d.correct} of ${d.total} correct` }),
    el('p', { class: 'muted', text: [d.wrong ? `${d.wrong} wrong` : '', d.blank ? `${d.blank} left blank` : ''].filter(Boolean).join(', ') || 'Nothing missed.' }),
    topics,
    el('p', { class: 'muted small', text: 'This is how one practice paper went, not a prediction of your grade. The answers you gave now count towards your readiness; blanks do not.' }),
    el('div', { class: 'q-actions' },
      missed.length ? el('button', { class: 'btn primary', id: 'revise-missed', onClick: () => { paper.data = null; reviseConcepts(missedConcepts.slice(0, 5)); } }, 'Practise what you missed') : null,
      el('button', { class: 'btn ghost', id: 'debrief-back', onClick: () => { paper.data = null; loadExam(); } }, 'Back to exam plan'))));

  if (missed.length) {
    body.appendChild(el('h3', { class: 'debrief-section', text: 'What you missed, and where your notes say it' }));
    missed.forEach((i) => body.appendChild(debriefItem(i)));
  }
  if (right.length) {
    const box = el('details', { class: 'card debrief-right' }, el('summary', { text: `${plural(right.length, 'question')} you got right` }));
    right.forEach((i) => box.appendChild(el('div', { class: 'right-item' }, el('p', { class: 'right-q', text: `${i.position}. ${i.question}` }), el('p', { class: 'muted small', text: i.answer }))));
    body.appendChild(box);
  }
  renderMath(body);
  window.scrollTo({ top: 0 });
  $('debrief-score').focus({ preventScroll: true });
}
function debriefItem(i) {
  const c = i.citation;
  return el('article', { class: 'card debrief-item' },
    el('div', { class: 'q-meta' }, el('span', { class: 'tag concept', text: i.concept + (i.week ? ` · Week ${i.week}` : '') }),
      el('span', { class: 'tag reason', text: i.outcome === 'blank' ? 'left blank' : 'wrong' })),
    el('h4', { class: 'debrief-q', text: `${i.position}. ${i.question}` }),
    el('dl', { class: 'answers' },
      i.answer ? el('dt', { text: 'You said' }) : null, i.answer ? el('dd', { class: 'yours', text: i.answer }) : null,
      el('dt', { text: 'Answer' }), el('dd', { class: 'theirs', text: i.correct_answer })),
    c ? el('div', { class: 'why-panel compact' }, el('div', { class: 'cite' },
      el('div', { class: 'lbl', text: 'From your notes' }), el('div', { class: 'loc', text: c.source_label }),
      el('blockquote', { text: `“${c.quote}”` }))) : null,
    i.explanation ? el('p', { class: 'muted small', text: i.explanation }) : null);
}
