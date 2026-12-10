'use strict';
/* Memory — organiser ses pensées : Capturer → Ranger → Comprendre → Retenir.
   Tout est stocké localement (localStorage + IndexedDB pour l'audio).
   Synchronisation optionnelle entre ordinateurs via un Gist GitHub privé. */

// ---------------------------------------------------------------- utils
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const now = () => Date.now();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const DAY = 864e5;
const fmtDate = ts => new Date(ts).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtDur = ms => { const s = Math.round(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;

const KINDS = {
  idee:     { label: 'Idées',              one: 'Idée',       hint: 'tout ce qui te passe par la tête' },
  fait:     { label: 'À retenir',          one: 'À retenir',  hint: 'faits, définitions — « terme :: définition »' },
  question: { label: 'Questions ouvertes', one: 'Question',   hint: 'ce qui reste flou' },
  action:   { label: 'Actions',            one: 'Action',     hint: 'ce qu’il faut faire' },
  decision: { label: 'Décisions',          one: 'Décision',   hint: 'ce qui est tranché' },
};
const KIND_ORDER = ['idee', 'fait', 'question', 'action', 'decision'];
const SPACE_COLORS = ['#6366f1', '#0d9488', '#f59e0b', '#e11d48', '#0ea5e9', '#8b5cf6', '#16a34a', '#64748b'];

// ---------------------------------------------------------------- state
const KEY = 'memory.data.v1', SKEY = 'memory.settings.v1';
let S, CFG;
let view = { name: 'inbox', id: null };
let topicTab = 'structure', pendingTab = null;
const busyRecs = new Set();

function defaultCfg() {
  return { lang: 'fr-FR', apiUrl: 'https://api.openai.com/v1', apiModel: 'gpt-4o-transcribe', apiKey: '', autoHQ: true, gistToken: '', gistId: '' };
}
function seed() {
  const w = { id: uid(), name: 'Boulot', color: SPACE_COLORS[0] }, p = { id: uid(), name: 'Perso', color: SPACE_COLORS[1] };
  const g = { id: uid(), spaceId: p.id, parentId: null, title: 'Mode d’emploi', summary: 'Capturer vite, ranger en un clic, structurer pour comprendre, réviser pour retenir.', created: now(), updated: now() };
  let t = now() - 1000;
  const T = (text, kind, topicId = g.id) => ({ id: uid(), topicId, text, kind, done: false, created: t++, updated: t });
  return {
    version: 1, updatedAt: now(), spaces: [w, p], topics: [g], recordings: [],
    thoughts: [
      T('Une ligne = une pensée. Tape, appuie sur Entrée, c’est rangé.', 'idee'),
      T('Colle une liste : chaque ligne devient une pensée séparée.', 'idee'),
      T('Finis une phrase par « ? » pour en faire une question ouverte', 'question'),
      T('Commence par « ! » pour créer une action à cocher', 'action'),
      T('Commence par « = » pour noter une décision', 'decision'),
      T('Point à retenir :: commence par « > » ou écris « terme :: définition » — il sera proposé en révision', 'fait'),
      T('Relier deux sujets :: écris [[Nom du sujet]] dans une pensée (le sujet est créé s’il n’existe pas)', 'fait'),
      T('Clique sur la pastille de couleur pour changer le type d’une pensée, ou glisse-la dans une autre colonne', 'idee'),
      T('Glisse une pensée sur un sujet de la barre latérale pour la déplacer', 'idee'),
      T('Le bouton rouge (ou Alt+R) enregistre et retranscrit une conversation dans le sujet ouvert', 'idee'),
      T('Ctrl+K pour tout retrouver, Alt+N pour capturer une pensée de n’importe où', 'idee'),
      T('Cette pensée attend d’être rangée : clique sur une suggestion de sujet juste en dessous', 'idee', null),
    ],
  };
}
function load() {
  try { S = JSON.parse(localStorage.getItem(KEY)); } catch { S = null; }
  if (!S || !Array.isArray(S.spaces)) { S = seed(); persist(false); }
  S.recordings ||= []; S.topics ||= []; S.thoughts ||= [];
  try { CFG = Object.assign(defaultCfg(), JSON.parse(localStorage.getItem(SKEY) || '{}')); } catch { CFG = defaultCfg(); }
}
function saveCfg() { localStorage.setItem(SKEY, JSON.stringify(CFG)); }
function persist(touch = true) {
  if (touch) S.updatedAt = now();
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Stockage plein : exporte une sauvegarde'); }
  if (touch) Sync.schedule();
}
function commit() { persist(); render(); }

// ---------------------------------------------------------------- audio storage (IndexedDB)
const AudioDB = {
  _db: null,
  open() {
    return this._db ||= new Promise((res, rej) => {
      const r = indexedDB.open('memory-audio', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('audio');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },
  async tx(mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const tx = db.transaction('audio', mode); const req = fn(tx.objectStore('audio'));
      tx.oncomplete = () => res(req?.result); tx.onerror = () => rej(tx.error);
    });
  },
  put(id, blob) { return this.tx('readwrite', s => s.put(blob, id)); },
  get(id) { return this.tx('readonly', s => s.get(id)); },
  del(id) { return this.tx('readwrite', s => s.delete(id)); },
};

// ---------------------------------------------------------------- model helpers
const space = id => S.spaces.find(s => s.id === id);
const topic = id => S.topics.find(t => t.id === id);
const thought = id => S.thoughts.find(t => t.id === id);
const rec = id => S.recordings.find(r => r.id === id);
const topicByName = n => S.topics.find(t => norm(t.title) === norm(n.trim()));
const thoughtsOf = tid => S.thoughts.filter(t => t.topicId === tid);
const inbox = () => S.thoughts.filter(t => !t.topicId).sort((a, b) => b.created - a.created);
const childrenOf = tid => S.topics.filter(t => t.parentId === tid);
const currentSpaceId = () => view.name === 'space' ? view.id : view.name === 'topic' ? topic(view.id)?.spaceId : S.spaces[0]?.id;

function parseLine(raw) {
  let s = raw.trim().replace(/^[-*•]\s+/, ''), kind = 'idee';
  const m = s.match(/^(!|\[\s?\]|>|=|\?)\s*/);
  if (m) { kind = { '!': 'action', '>': 'fait', '=': 'decision', '?': 'question' }[m[1]] || 'action'; s = s.slice(m[0].length); }
  else if (/^(todo|à faire|a faire)\s*[:\-]\s*/i.test(s)) { kind = 'action'; s = s.replace(/^(todo|à faire|a faire)\s*[:\-]\s*/i, ''); }
  else if (/\?\s*$/.test(s)) kind = 'question';
  else if (/^(il faut|il faudra|faut|je dois|on doit|nous devons|tu dois|penser à|ne pas oublier|rappeler|envoyer|appeler)\b/i.test(s)) kind = 'action';
  else if (/^(on a décidé|j'ai décidé|j’ai décidé|décision|on part sur|c'est décidé|validé)\b/i.test(s)) kind = 'decision';
  else if (s.includes('::')) kind = 'fait';
  return { text: s.trim(), kind };
}
function ensureLinks(text, spaceId) {
  for (const m of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const n = m[1].trim();
    if (n && !topicByName(n)) S.topics.push(newTopic(n, spaceId || S.spaces[0].id));
  }
}
function newTopic(title, spaceId, parentId = null) {
  return { id: uid(), spaceId, parentId, title, summary: '', created: now(), updated: now() };
}
function addThoughts(raw, topicId, extra = {}) {
  const lines = raw.split(/\n+/).map(l => l.trim()).filter(Boolean);
  const sid = topicId ? topic(topicId)?.spaceId : currentSpaceId();
  const created = [];
  lines.forEach((l, i) => {
    const { text, kind } = parseLine(l);
    if (!text) return;
    ensureLinks(text, sid);
    const t = { id: uid(), topicId: topicId || null, text, kind, done: false, created: now() + i, updated: now(), ...extra };
    S.thoughts.push(t); created.push(t);
  });
  if (topicId) touchTopic(topicId);
  return created;
}
function touchTopic(id) { const t = topic(id); if (t) t.updated = now(); }

// ---------------------------------------------------------------- suggestions (où ranger ?)
const STOP = new Set(('les des une un le la de du et en au aux pour par sur dans avec que qui quoi est sont pas plus mais ou donc car ce cet cette ces mon ma mes ton ta tes son sa ses nos vos leur leurs nous vous ils elles il elle on je tu se ne lui elle être avoir fait faire comme tout tous toute très bien aussi alors encore faut peut doit sans sous entre vers chez quand comment pourquoi dont the and for with that this from are was you your have will not but what can all').split(' '));
const tokens = s => norm(s).split(/[^a-z0-9]+/).filter(w => w.length > 2 && !STOP.has(w)).map(w => w.slice(0, 6));
function topicIndex() {
  const idx = new Map();
  for (const tp of S.topics) {
    const m = new Map();
    const add = (s, w) => tokens(s).forEach(k => m.set(k, Math.max(m.get(k) || 0, w)));
    thoughtsOf(tp.id).forEach(t => add(t.text, 1));
    add(tp.summary || '', 2); add(tp.title, 4);
    idx.set(tp.id, m);
  }
  return idx;
}
function suggest(th, idx) {
  const out = [];
  for (const m of th.text.matchAll(/\[\[([^\]]+)\]\]/g)) { const tp = topicByName(m[1]); if (tp && !out.includes(tp)) out.push(tp); }
  const words = [...new Set(tokens(th.text))];
  const scored = S.topics.map(tp => {
    const m = idx.get(tp.id); let sc = 0;
    words.forEach(w => sc += m.get(w) || 0);
    return { tp, sc };
  }).filter(x => x.sc > 0 && !out.includes(x.tp)).sort((a, b) => b.sc - a.sc);
  scored.slice(0, 3 - Math.min(out.length, 3)).forEach(x => out.push(x.tp));
  const smart = out.length;
  if (out.length < 3) [...S.topics].sort((a, b) => b.updated - a.updated).forEach(tp => { if (out.length < 3 && !out.includes(tp)) out.push(tp); });
  return out.map((tp, i) => ({ tp, smart: i < smart }));
}

// ---------------------------------------------------------------- text formatting
function fmt(text) {
  return String(text).split(/(\[\[[^\]]+\]\]|https?:\/\/[^\s<]+|::|\*\*[^*]+\*\*)/).map((p, i) => {
    if (i % 2 === 0) return esc(p);
    if (p.startsWith('[[')) {
      const n = p.slice(2, -2), tp = topicByName(n);
      return tp ? `<a class="wl" href="#/topic/${tp.id}">${esc(n)}</a>` : `<span class="wl missing">${esc(n)}</span>`;
    }
    if (p === '::') return '<span class="sep">→</span>';
    if (p.startsWith('**')) return `<b>${esc(p.slice(2, -2))}</b>`;
    return `<a href="${esc(p)}" target="_blank" rel="noopener">${esc(p)}</a>`;
  }).join('');
}
const plain = s => String(s).replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\*\*/g, '').replace(/\s*::\s*/g, ' → ');
const trunc = (s, n) => (s = plain(s)).length > n ? s.slice(0, n - 1) + '…' : s;

// ---------------------------------------------------------------- review (répétition espacée)
const BOX_DAYS = [0, 1, 3, 7, 16, 35, 90, 180];
const reviewable = t => t.topicId && (t.kind === 'fait' || t.text.includes('::'));
const isDue = t => !t.rv || t.rv.due <= now();
const dueCards = () => S.thoughts.filter(t => reviewable(t) && isDue(t));
let reviewQueue = null, reviewRevealed = false;

// ---------------------------------------------------------------- rendering
function render() { renderSidebar(); renderMain(); }

function renderSidebar() {
  const nIn = inbox().length, nDue = dueCards().length;
  const nav = (href, ico, label, count, act, drop, hot) =>
    `<a class="nav-item ${act ? 'active' : ''}" href="${href}" ${drop ? `data-drop="${drop}"` : ''}><span class="nav-ico">${ico}</span>${label}${count ? `<span class="count ${hot ? 'hot' : ''}">${count}</span>` : ''}</a>`;
  let h = `<div class="brand"><i></i>Memory</div>
    <button class="search-btn" data-act="palette">⌕ Rechercher, ouvrir… <kbd>Ctrl K</kbd></button>
    ${nav('#/inbox', '✎', 'Boîte à pensées', nIn, view.name === 'inbox', 'inbox', nIn > 0)}
    ${nav('#/review', '↻', 'Réviser', nDue, view.name === 'review', '', false)}
    ${nav('#/recordings', '●', 'Enregistrements', S.recordings.length, view.name === 'recordings')}`;
  const tree = (tp, depth) => {
    const kids = childrenOf(tp.id).sort((a, b) => a.title.localeCompare(b.title));
    const n = thoughtsOf(tp.id).length;
    return `<a class="nav-item topic-link ${depth ? 'child' : ''} ${view.name === 'topic' && view.id === tp.id ? 'active' : ''}" href="#/topic/${tp.id}" data-drop="topic:${tp.id}">
      <span class="t">${esc(tp.title || 'Sans titre')}</span>${n ? `<span class="count">${n}</span>` : ''}</a>` + (depth < 3 ? kids.map(k => tree(k, depth + 1)).join('') : '');
  };
  for (const sp of S.spaces) {
    const roots = S.topics.filter(t => t.spaceId === sp.id && (!t.parentId || !topic(t.parentId))).sort((a, b) => b.updated - a.updated);
    h += `<div class="space"><div class="space-head"><span class="sdot" style="background:${sp.color}"></span>
      <a href="#/space/${sp.id}" class="${view.name === 'space' && view.id === sp.id ? 'active' : ''}">${esc(sp.name)}</a>
      <button class="icon-btn" title="Nouveau sujet dans ${esc(sp.name)}" data-act="new-topic" data-space="${sp.id}">+</button></div>
      ${roots.map(t => tree(t, 0)).join('') || `<div class="muted small" style="padding:4px 22px">Aucun sujet</div>`}</div>`;
  }
  h += `<button class="nav-item" style="border:none;background:none;margin-top:8px;color:var(--muted)" data-act="new-space"><span class="nav-ico">+</span>Nouvel espace</button>
    <div class="side-foot">${nav('#/settings', '⚙', 'Réglages & synchro', '', view.name === 'settings')}
    <div class="sync-state" id="sync-state">${Sync.label()}</div></div>`;
  $('#sidebar').innerHTML = h;
}

function renderMain() {
  const m = $('#main');
  const fn = { inbox: vInbox, topic: vTopic, space: vSpace, review: vReview, recordings: vRecordings, settings: vSettings }[view.name] || vInbox;
  m.innerHTML = fn();
  if (wantTitleFocus && view.name === 'topic') { wantTitleFocus = false; $('.topic-title')?.focus(); }
  hydrateAudio();
  autosize();
}

function captureBox(ph, opts = {}) {
  return `<div class="capture ${opts.big ? 'big' : ''}">
    <textarea id="capture" rows="1" placeholder="${esc(ph)}" data-topic="${opts.topicId || ''}"></textarea>
    <div class="capture-foot"><span class="kind-preview" id="kind-preview"></span><span class="grow"></span>
      <span><code>?</code> question · <code>!</code> action · <code>&gt;</code> à retenir · <code>=</code> décision · <code>[[sujet]]</code> lien · <code>Entrée</code> ajouter</span></div>
  </div>`;
}

function thoughtCard(t, opts = {}) {
  const r = t.recId && rec(t.recId);
  const tp = opts.showTopic && t.topicId && topic(t.topicId);
  return `<div class="thought k-${t.kind} ${t.done ? 'done' : ''}" draggable="true" data-id="${t.id}">
    <button class="kdot" data-act="cycle-kind" title="${KINDS[t.kind].one} — cliquer pour changer"></button>
    ${t.kind === 'action' ? `<input type="checkbox" data-act="toggle-done" ${t.done ? 'checked' : ''} title="Fait">` : ''}
    <div class="t-body">
      <div class="t-text">${fmt(t.text)}</div>
      ${opts.meta !== false ? `<div class="t-meta">${tp ? `<a href="#/topic/${tp.id}">${esc(tp.title)}</a>` : ''}${t.kind === 'question' && t.done ? '<span>résolue</span>' : ''}
        ${r ? `<span>● extrait de « ${esc(trunc(r.title, 30))} »</span>` : ''}${opts.date ? `<span>${fmtDate(t.created)}</span>` : ''}</div>` : ''}
      ${opts.extra || ''}
    </div>
    <div class="t-tools">
      ${t.kind === 'question' ? `<button data-act="toggle-done" title="${t.done ? 'Rouvrir' : 'Marquer résolue'}">✓</button>` : ''}
      <button data-act="edit" title="Modifier (double-clic)">✎</button>
      <button data-act="move" title="Déplacer vers un sujet">↗</button>
      <button data-act="del" title="Supprimer">✕</button>
    </div>
  </div>`;
}

// ----- Inbox
function vInbox() {
  const items = inbox();
  const idx = topicIndex();
  const recent = [...S.topics].sort((a, b) => b.updated - a.updated).slice(0, 6);
  return `<h1>Qu’as-tu en tête ?</h1>
    <p class="sub">Vide ta tête ici, sans réfléchir à où ça va. Range ensuite en un clic grâce aux suggestions.</p>
    ${captureBox('Une idée, une question, une tâche… (Entrée pour ajouter)', { big: true })}
    ${items.length ? `<h2>À ranger <span class="muted">(${items.length})</span></h2>` +
      items.map(t => thoughtCard(t, {
        date: true, extra: `<div class="sugg-row"><span class="lbl">Ranger dans :</span>${suggest(t, idx).map(({ tp, smart }) =>
          `<button class="chip sugg" data-act="file" data-topic="${tp.id}" title="${smart ? 'Suggestion basée sur le contenu' : 'Sujet récent'}">${smart ? '✦ ' : ''}<b>${esc(tp.title)}</b></button>`).join('')}
          <button class="chip" data-act="move">Autre…</button><button class="chip" data-act="file-new">+ Nouveau sujet</button></div>`
      })).join('')
      : `<div class="empty">Tout est rangé. Esprit clair ✓</div>`}
    ${recent.length ? `<h2>Sujets récents</h2><div class="row">${recent.map(tp => `<a class="chip" href="#/topic/${tp.id}"><span class="sdot" style="background:${space(tp.spaceId)?.color}"></span>${esc(tp.title)}</a>`).join('')}</div>` : ''}`;
}

// ----- Topic
function vTopic() {
  const tp = topic(view.id);
  if (!tp) return `<div class="empty">Ce sujet n’existe plus. <a href="#/inbox">Retour</a></div>`;
  const sp = space(tp.spaceId);
  const ths = thoughtsOf(tp.id);
  const chain = []; let p = tp.parentId && topic(tp.parentId);
  while (p && chain.length < 5) { chain.unshift(p); p = p.parentId && topic(p.parentId); }
  const recs = S.recordings.filter(r => r.topicId === tp.id);
  const actions = ths.filter(t => t.kind === 'action'), doneA = actions.filter(t => t.done).length;
  const openQ = ths.filter(t => t.kind === 'question' && !t.done).length;
  let body;
  if (topicTab === 'map') body = mindmap(tp);
  else if (topicTab === 'recs') body = (recs.length ? recs.sort((a, b) => b.created - a.created).map(recCard).join('') :
    `<div class="empty">Aucun enregistrement. Clique sur le bouton rouge pour enregistrer une conversation dans ce sujet.</div>`);
  else body = `<div class="board">${KIND_ORDER.map(k => {
      const list = ths.filter(t => t.kind === k).sort((a, b) => (a.done - b.done) || (a.created - b.created));
      return `<div class="section k-${k} ${list.length ? '' : 'empty-sec'}" data-drop="kind:${k}">
        <div class="section-head"><span class="bar"></span>${KINDS[k].label} <span class="n">${list.length || ''}</span><span class="hint">${KINDS[k].hint}</span></div>
        ${list.length ? list.map(t => thoughtCard(t)).join('') : `<div class="zone">Glisse ici ou tape ${{ idee: 'simplement', fait: '« > »', question: 'une phrase finissant par « ? »', action: '« ! »', decision: '« = »' }[k]}</div>`}
      </div>`;
    }).join('')}</div>`;
  return `<div class="crumbs"><span class="sdot" style="background:${sp?.color}"></span><a href="#/space/${sp?.id}">${esc(sp?.name)}</a>
      ${chain.map(c => `› <a href="#/topic/${c.id}">${esc(c.title)}</a>`).join('')}</div>
    <h1 class="topic-title" contenteditable="true" spellcheck="false" data-field="title" data-ph="Titre du sujet">${esc(tp.title)}</h1>
    <div class="summary"><div class="summary-label">En une phrase</div>
      <div contenteditable="true" data-field="summary" data-ph="Explique ce sujet en une phrase simple, comme à un ami. Si tu n’y arrives pas, regarde tes questions ouvertes.">${esc(tp.summary || '')}</div></div>
    <div class="toolbar">
      <div class="tabs">
        <button class="${topicTab === 'structure' ? 'on' : ''}" data-act="tab" data-tab="structure">Structure</button>
        <button class="${topicTab === 'map' ? 'on' : ''}" data-act="tab" data-tab="map">Carte mentale</button>
        <button class="${topicTab === 'recs' ? 'on' : ''}" data-act="tab" data-tab="recs">Enregistrements${recs.length ? ` (${recs.length})` : ''}</button>
      </div>
      <span class="grow"></span>
      ${openQ ? `<span class="chip k-question"><span class="kdot" style="margin:0"></span>${plural(openQ, 'question')} ouverte${openQ > 1 ? 's' : ''}</span>` : ''}
      ${actions.length ? `<span class="chip">Actions ${doneA}/${actions.length} <span class="progress"><i style="width:${(doneA / actions.length) * 100}%"></i></span></span>` : ''}
      <button class="btn sm" data-act="topic-menu">⋯</button>
    </div>
    ${topicTab === 'recs' ? '<div style="height:16px"></div>' : captureBox(`Ajouter à « ${tp.title} »…`, { topicId: tp.id })}
    ${body}
    ${relatedBlock(tp)}`;
}

function relatedBlock(tp) {
  const kids = childrenOf(tp.id);
  const name = norm(tp.title);
  const back = S.thoughts.filter(t => t.topicId !== tp.id && [...t.text.matchAll(/\[\[([^\]]+)\]\]/g)].some(m => norm(m[1].trim()) === name));
  const out = new Set();
  thoughtsOf(tp.id).forEach(t => [...t.text.matchAll(/\[\[([^\]]+)\]\]/g)].forEach(m => { const x = topicByName(m[1]); if (x && x.id !== tp.id) out.add(x); }));
  return `<h2>Connexions</h2><div class="related">
    <div class="card"><h3>Sous-sujets</h3>${kids.length ? `<ul>${kids.map(k => `<li><a class="wl" href="#/topic/${k.id}">${esc(k.title)}</a></li>`).join('')}</ul>` : '<div class="muted small">Découpe un sujet complexe en morceaux plus simples.</div>'}
      <button class="btn sm" style="margin-top:10px" data-act="new-sub">+ Sous-sujet</button></div>
    <div class="card"><h3>Relié à</h3>${out.size ? `<ul>${[...out].map(k => `<li><a class="wl" href="#/topic/${k.id}">${esc(k.title)}</a></li>`).join('')}</ul>` : '<div class="muted small">Écris [[Autre sujet]] dans une pensée pour créer un lien.</div>'}</div>
    <div class="card"><h3>Mentionné dans</h3>${back.length ? back.map(t => `<div class="backref">${fmt(t.text)}<div class="from">dans <a class="wl" href="#/topic/${t.topicId}">${esc(topic(t.topicId)?.title || 'Boîte à pensées')}</a></div></div>`).join('') : '<div class="muted small">Aucun autre sujet ne mentionne celui-ci.</div>'}</div>
  </div>`;
}

// ----- Mind map (SVG auto-généré)
function mindmap(tp) {
  const ths = thoughtsOf(tp.id);
  const branches = KIND_ORDER.map(k => ({ label: KINDS[k].label, color: `var(--k-${k})`, leaves: ths.filter(t => t.kind === k).map(t => ({ text: trunc(t.text, 54), id: t.id, done: t.done })) })).filter(b => b.leaves.length);
  const linked = [...childrenOf(tp.id)];
  ths.forEach(t => [...t.text.matchAll(/\[\[([^\]]+)\]\]/g)].forEach(m => { const x = topicByName(m[1]); if (x && x.id !== tp.id && !linked.includes(x)) linked.push(x); }));
  if (linked.length) branches.push({ label: 'Sujets liés', color: 'var(--muted)', leaves: linked.map(x => ({ text: trunc(x.title, 54), topic: x.id })) });
  if (!branches.length) return `<div class="empty">Ajoute des pensées : la carte mentale se construit toute seule.</div>`;
  const LH = 24, GAP = 22, CW = 6.9;
  const sides = [[], []], h = [0, 0];
  branches.forEach(b => { const s = h[0] <= h[1] ? 0 : 1; sides[s].push(b); h[s] += b.leaves.length * LH + GAP; });
  const maxW = side => Math.max(0, ...side.flatMap(b => b.leaves.map(l => l.text.length * CW)));
  const centerW = Math.min(260, Math.max(120, trunc(tp.title, 34).length * 9 + 30));
  const BR = centerW / 2 + 70;
  const labW = side => Math.max(0, ...side.map(b => b.label.length * 8.2 + 14));
  const LFs = [BR + labW(sides[0]) + 70, BR + labW(sides[1]) + 70];
  const wl = maxW(sides[1]), wr = maxW(sides[0]);
  const cx = 30 + (sides[1].length ? wl + LFs[1] : centerW / 2 + 10);
  const W = cx + (sides[0].length ? LFs[0] + wr : centerW / 2 + 10) + 30;
  const H = Math.max(h[0], h[1], 80) + 40, cy = H / 2;
  let g = '';
  sides.forEach((side, si) => {
    const dir = si === 0 ? 1 : -1;
    let y = cy - h[si] / 2 + 10;
    side.forEach(b => {
      const bh = b.leaves.length * LH, by = y + bh / 2, bx = cx + dir * BR;
      g += `<path d="M${cx + dir * centerW / 2},${cy} C${cx + dir * (centerW / 2 + 60)},${cy} ${bx - dir * 70},${by} ${bx - dir * 8},${by}" stroke="${b.color}" stroke-width="3" fill="none" opacity=".75"/>`;
      g += `<text x="${bx}" y="${by + 5}" text-anchor="${dir > 0 ? 'start' : 'end'}" font-size="14" font-weight="700" style="fill:${b.color}">${esc(b.label)}</text>`;
      const lw = b.label.length * 8.2 + 14, LF = LFs[si];
      b.leaves.forEach((l, i) => {
        const ly = y + i * LH + LH / 2, lx = cx + dir * LF;
        g += `<path d="M${bx + dir * lw},${by} C${bx + dir * (lw + 40)},${by} ${lx - dir * 50},${ly} ${lx - dir * 6},${ly}" stroke="${b.color}" stroke-width="1.5" fill="none" opacity=".45"/>`;
        g += `<g class="leaf" ${l.topic ? `data-goto="${l.topic}"` : `data-focus="${l.id}"`}><text x="${lx}" y="${ly + 4}" font-size="13" text-anchor="${dir > 0 ? 'start' : 'end'}" ${l.done ? 'text-decoration="line-through" opacity=".55"' : ''}>${esc(l.text)}</text></g>`;
      });
      y += bh + GAP;
    });
  });
  g += `<g class="center"><rect x="${cx - centerW / 2}" y="${cy - 22}" width="${centerW}" height="44" rx="22"/><text x="${cx}" y="${cy + 5}" font-size="15" text-anchor="middle">${esc(trunc(tp.title, 34))}</text></g>`;
  return `<div class="mindmap"><svg style="width:100%;max-width:${W}px;height:auto;min-width:${Math.min(W, 640)}px" viewBox="0 0 ${W} ${H}">${g}</svg></div>
    <p class="muted small">Clique sur une branche pour retrouver la pensée. La carte reflète automatiquement la structure du sujet.</p>`;
}

// ----- Space overview
function vSpace() {
  const sp = space(view.id);
  if (!sp) return `<div class="empty">Espace introuvable</div>`;
  const tps = S.topics.filter(t => t.spaceId === sp.id).sort((a, b) => b.updated - a.updated);
  const todo = S.thoughts.filter(t => t.kind === 'action' && !t.done && topic(t.topicId)?.spaceId === sp.id);
  const qs = S.thoughts.filter(t => t.kind === 'question' && !t.done && topic(t.topicId)?.spaceId === sp.id);
  const card = tp => {
    const ths = thoughtsOf(tp.id), n = ths.length || 1;
    return `<div class="card tcard" data-goto="${tp.id}"><h3>${esc(tp.title)}</h3>
      <p class="${tp.summary ? '' : 'nosum'}">${tp.summary ? esc(tp.summary) : 'Pas encore résumé en une phrase'}</p>
      <div class="kbar">${KIND_ORDER.map(k => { const c = ths.filter(t => t.kind === k).length; return c ? `<i class="k-${k}" style="width:${c / n * 100}%"></i>` : ''; }).join('')}</div>
      <div class="stats"><span>${plural(ths.length, 'pensée')}</span>${ths.filter(t => t.kind === 'question' && !t.done).length ? `<span>${ths.filter(t => t.kind === 'question' && !t.done).length} ?</span>` : ''}<span>${fmtDate(tp.updated)}</span></div></div>`;
  };
  return `<div class="row"><h1 style="flex:1"><span class="sdot" style="background:${sp.color};display:inline-block;width:14px;height:14px;margin-right:8px"></span>${esc(sp.name)}</h1>
      <button class="btn sm" data-act="rename-space">Renommer</button><button class="btn sm" data-act="del-space">Supprimer</button></div>
    <p class="sub">Vue d’ensemble : chaque carte est un sujet. La barre de couleur montre sa composition (idées, points à retenir, questions, actions, décisions).</p>
    <div class="two-col"><div class="grid-cards">${tps.map(card).join('')}<div class="card tcard new" data-act="new-topic" data-space="${sp.id}">+ Nouveau sujet</div></div>
    <div>
      <h2 style="margin-top:0">À faire <span class="muted">(${todo.length})</span></h2>
      ${todo.length ? todo.map(t => thoughtCard(t, { showTopic: true })).join('') : '<div class="muted small">Aucune action en cours.</div>'}
      <h2>Questions ouvertes <span class="muted">(${qs.length})</span></h2>
      ${qs.length ? qs.map(t => thoughtCard(t, { showTopic: true })).join('') : '<div class="muted small">Aucune zone d’ombre.</div>'}
    </div></div>`;
}

// ----- Review
function vReview() {
  if (!reviewQueue) reviewQueue = dueCards().sort(() => Math.random() - .5).slice(0, 25).map(t => t.id);
  const total = S.thoughts.filter(reviewable).length;
  const head = `<h1>Réviser</h1><p class="sub">Les points « À retenir » reviennent à intervalles croissants (1, 3, 7, 16, 35 jours…) : c’est la répétition espacée, la méthode la plus efficace pour mémoriser.</p>`;
  const cur = reviewQueue.map(thought).find(Boolean);
  if (!cur) return head + `<div class="empty">${total ? 'Rien à réviser pour l’instant. Reviens demain ✓' : 'Aucun point à retenir encore. Ajoute des pensées commençant par « > » ou du type « terme :: définition ».'}</div>
      ${total ? `<div style="text-align:center;margin-top:14px"><button class="btn" data-act="review-all">Tout réviser quand même (${total})</button></div>` : ''}`;
  const tp = topic(cur.topicId);
  let front, back;
  if (cur.text.includes('::')) { const i = cur.text.indexOf('::'); front = fmt(cur.text.slice(0, i).trim()); back = fmt(cur.text.slice(i + 2).trim()); }
  else {
    const w = cur.text.split(/\s+/);
    if (w.length > 7) { front = esc(plain(w.slice(0, Math.ceil(w.length * .35)).join(' '))) + ' …'; back = fmt(cur.text); }
    else { front = `Que retiens-tu sur « ${esc(tp?.title)} » ?`; back = fmt(cur.text); }
  }
  return head + `<div class="muted small" style="text-align:center">${reviewQueue.length} carte${reviewQueue.length > 1 ? 's' : ''} restante${reviewQueue.length > 1 ? 's' : ''}</div>
    <div class="card review-card">
      <div class="ctx">${esc(space(tp?.spaceId)?.name)} › <a class="wl" href="#/topic/${tp?.id}">${esc(tp?.title)}</a>${tp?.summary ? ` — ${esc(trunc(tp.summary, 90))}` : ''}</div>
      <div class="front">${front}</div>
      ${reviewRevealed ? `<div class="back">${back}</div>
        <div class="review-actions">
          <button class="btn" data-act="grade" data-g="0">✕ Oublié <span class="muted small">(revient vite)</span></button>
          <button class="btn" data-act="grade" data-g="1">~ Hésitant</button>
          <button class="btn primary" data-act="grade" data-g="2">✓ Je savais</button>
        </div>` : `<div class="review-actions"><button class="btn primary" data-act="reveal">Afficher la réponse <kbd style="color:#fff;border-color:#fff8">Espace</kbd></button></div>`}
    </div>`;
}
function grade(g) {
  const t = thought(reviewQueue[0]); reviewQueue.shift(); reviewRevealed = false;
  if (t) {
    let box = t.rv?.box || 0;
    if (g === 0) { box = 0; reviewQueue.splice(Math.min(3, reviewQueue.length), 0, t.id); t.rv = { box, due: now() + 10 * 60e3 }; }
    else { box = g === 1 ? Math.max(1, box) : Math.min(box + 1, BOX_DAYS.length - 1); t.rv = { box, due: now() + BOX_DAYS[box] * DAY - 3600e3 }; }
  }
  commit();
}

// ----- Recordings
function vRecordings() {
  const list = [...S.recordings].sort((a, b) => b.created - a.created);
  return `<div class="row"><h1 style="flex:1">Enregistrements</h1>
      <label class="btn sm">Importer un fichier audio<input type="file" accept="audio/*,video/mp4,video/webm" id="audio-import" hidden></label></div>
    <p class="sub">Clique sur le bouton rouge pour enregistrer. La transcription s’affiche en direct ; les passages incertains sont <span class="seg low" style="padding:0 3px">surlignés</span>.
      ${CFG.apiKey ? 'La transcription haute précision est activée.' : 'Pour une transcription haute précision, <a class="wl" href="#/settings">ajoute une clé API</a>.'}</p>
    ${list.length ? list.map(recCard).join('') : `<div class="empty">Aucun enregistrement pour l’instant.</div>`}`;
}
function recCard(r) {
  const tp = r.topicId && topic(r.topicId);
  const busy = busyRecs.has(r.id);
  const segs = r.segs || [];
  const tr = segs.length ? segs.map(s => {
    const low = s.conf != null && s.conf > 0 && s.conf < .75;
    return `<span class="seg ${low ? 'low' : ''}" ${s.conf ? `title="Confiance ${Math.round(s.conf * 100)} %"` : ''}>${esc(s.text)}</span>`;
  }).join(' ') : '';
  return `<div class="card rec-card" data-rec="${r.id}">
    <div class="rec-head"><input class="rec-title" value="${esc(r.title)}" data-rec-title="${r.id}">
      <span class="muted small">${fmtDate(r.created)} · ${fmtDur(r.duration || 0)}</span>
      ${r.source === 'hq' ? `<span class="badge hq" title="${esc(r.model || '')}">Haute précision</span>` : segs.length ? '<span class="badge">Transcription navigateur</span>' : ''}
      ${tp ? `<a class="chip" href="#/topic/${tp.id}">${esc(tp.title)}</a>` : view.name !== 'topic' ? '<span class="chip">Boîte à pensées</span>' : ''}</div>
    ${r.hasAudio ? `<audio controls preload="none" data-audio="${r.id}"></audio>` : ''}
    <div class="transcript editable" contenteditable="true" data-rec-text="${r.id}" data-ph="Pas de transcription. Lance la haute précision ou écris ici.">${tr}</div>
    <div class="rec-actions">
      <button class="btn sm ${CFG.apiKey ? 'primary' : ''}" data-act="hq" ${busy ? 'disabled' : ''}>${busy ? '<span class="spin"></span> Transcription en cours…' : r.source === 'hq' ? '↻ Re-transcrire (haute précision)' : '★ Transcription haute précision'}</button>
      <button class="btn sm" data-act="extract" ${segs.length ? '' : 'disabled'}>Transformer en pensées</button>
      <button class="btn sm" data-act="rec-move">Ranger dans…</button>
      <button class="btn sm" data-act="rec-copy">Copier le texte</button>
      ${r.hasAudio ? `<button class="btn sm" data-act="rec-dl">Télécharger l’audio</button>` : ''}
      <span class="grow"></span><button class="btn sm ghost" data-act="rec-del">Supprimer</button>
    </div></div>`;
}
const audioURLs = new Map();
async function hydrateAudio() {
  for (const a of $$('audio[data-audio]')) {
    const id = a.dataset.audio;
    if (!audioURLs.has(id)) {
      const b = await AudioDB.get(id).catch(() => null);
      audioURLs.set(id, b ? URL.createObjectURL(b) : null);
    }
    const u = audioURLs.get(id);
    if (u) a.src = u; else a.replaceWith(Object.assign(document.createElement('div'), { className: 'muted small', textContent: 'Audio enregistré sur un autre appareil (seul le texte est synchronisé).' }));
  }
}

// ----- Settings
function vSettings() {
  return `<div class="settings"><h1>Réglages</h1><p class="sub">Tes données restent dans ce navigateur. Les clés ne sont jamais synchronisées.</p>
    <div class="card"><h2>Transcription</h2>
      <div class="field"><label>Langue parlée</label><select data-cfg="lang">
        ${[['fr-FR', 'Français'], ['en-US', 'Anglais (US)'], ['en-GB', 'Anglais (UK)'], ['es-ES', 'Espagnol'], ['de-DE', 'Allemand'], ['it-IT', 'Italien'], ['pt-PT', 'Portugais']].map(([v, l]) => `<option value="${v}" ${CFG.lang === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="field"><label>Transcription haute précision (recommandé)</label>
        <div class="help">La transcription en direct du navigateur est pratique mais approximative (et ne fonctionne que dans Chrome / Edge). Pour un niveau de confiance élevé, l’audio est envoyé à un modèle spécialisé (GPT-4o Transcribe ou Whisper large-v3) après l’enregistrement. Coût indicatif : ~0,40 € par heure avec OpenAI, moins avec Groq.</div>
        <div class="row"><button class="btn sm" data-act="preset" data-p="openai">OpenAI (GPT-4o Transcribe)</button><button class="btn sm" data-act="preset" data-p="groq">Groq (Whisper large-v3)</button></div></div>
      <div class="field"><label>Adresse de l’API</label><input data-cfg="apiUrl" value="${esc(CFG.apiUrl)}"></div>
      <div class="field"><label>Modèle</label><input data-cfg="apiModel" value="${esc(CFG.apiModel)}"></div>
      <div class="field"><label>Clé API</label><input type="password" data-cfg="apiKey" value="${esc(CFG.apiKey)}" placeholder="sk-…" autocomplete="off">
        <div class="help">Stockée uniquement dans ce navigateur. OpenAI : platform.openai.com/api-keys · Groq : console.groq.com/keys</div></div>
      <label class="row small"><input type="checkbox" data-cfg="autoHQ" ${CFG.autoHQ ? 'checked' : ''}> Lancer automatiquement la haute précision à la fin de chaque enregistrement</label>
    </div>
    <div class="card"><h2>Synchronisation entre ordinateurs</h2>
      <div class="help muted small" style="margin-bottom:12px">Pour retrouver tes pensées sur n’importe quel ordinateur, Memory peut les sauvegarder dans un <b>Gist secret</b> de ton compte GitHub. Crée un jeton sur github.com/settings/tokens (type « classic », seule la case <code>gist</code> cochée), colle-le ici, puis sur l’autre ordinateur colle le même jeton : le Gist est retrouvé automatiquement. Les fichiers audio restent sur l’appareil ; leurs transcriptions sont synchronisées.</div>
      <div class="field"><label>Jeton GitHub</label><input type="password" data-cfg="gistToken" value="${esc(CFG.gistToken)}" placeholder="ghp_…" autocomplete="off"></div>
      <div class="field"><label>Identifiant du Gist <span class="muted">(rempli automatiquement)</span></label><input data-cfg="gistId" value="${esc(CFG.gistId)}"></div>
      <div class="row"><button class="btn sm primary" data-act="sync-now">Synchroniser maintenant</button><span class="muted small">${Sync.label()}</span></div>
    </div>
    <div class="card"><h2>Sauvegarde</h2>
      <div class="row"><button class="btn sm" data-act="export">Exporter (JSON)</button><button class="btn sm" data-act="export-md">Exporter en Markdown</button>
      <label class="btn sm">Importer une sauvegarde<input type="file" accept="application/json,.json" id="import-file" hidden></label></div>
      <div class="help muted small" style="margin-top:10px">${S.spaces.length} espaces · ${S.topics.length} sujets · ${S.thoughts.length} pensées · ${S.recordings.length} enregistrements</div>
    </div>
    <div class="card"><h2>Raccourcis</h2><div class="small" style="line-height:2">
      <kbd>Ctrl K</kbd> rechercher / ouvrir · <kbd>Alt N</kbd> capturer une pensée · <kbd>Alt R</kbd> démarrer / arrêter l’enregistrement · <kbd>Double-clic</kbd> modifier une pensée · <kbd>Espace</kbd> révéler en révision</div></div>
  </div>`;
}

// ---------------------------------------------------------------- palette (recherche + choix de sujet)
let pal = null;
function openPalette(opts) {
  pal = { ...opts, sel: 0, items: [] };
  $('#palette').hidden = false;
  const inp = $('#pal-input'); inp.value = opts.initial || ''; inp.placeholder = opts.placeholder;
  palRefresh(); inp.focus();
}
function closePalette(cancel = true) { const p = pal; $('#palette').hidden = true; pal = null; if (cancel && p?.onCancel) p.onCancel(); }
function palRefresh() {
  const q = $('#pal-input').value;
  pal.items = pal.source(q); pal.sel = Math.min(pal.sel, Math.max(0, pal.items.length - 1));
  let sec = null;
  $('#pal-list').innerHTML = pal.items.map((it, i) => {
    const s = it.sec && it.sec !== sec ? `<div class="pal-sec">${esc(sec = it.sec)}</div>` : '';
    return s + `<div class="pal-item ${i === pal.sel ? 'sel' : ''}" data-i="${i}">${it.dot ? `<span class="sdot" style="background:${it.dot}"></span>` : ''}<span class="lab">${it.html || esc(it.label)}</span><span class="sub2">${esc(it.sub || '')}</span></div>`;
  }).join('') || '<div class="muted small" style="padding:14px">Aucun résultat</div>';
}
function palRun(i) { const it = pal?.items[i]; if (!it) return; closePalette(false); it.run(); }
function topicItems(q, { includeInbox, onPick }) {
  const nq = norm(q.trim());
  const tps = S.topics.filter(t => !nq || norm(t.title).includes(nq)).sort((a, b) => (norm(b.title).startsWith(nq) - norm(a.title).startsWith(nq)) || b.updated - a.updated).slice(0, 30);
  const items = [];
  if (includeInbox && (!nq || 'boite a pensees'.includes(nq))) items.push({ sec: 'Sujets', label: 'Boîte à pensées', sub: 'non rangé', run: () => onPick(null) });
  tps.forEach(t => items.push({ sec: 'Sujets', label: t.title, dot: space(t.spaceId)?.color, sub: space(t.spaceId)?.name, run: () => onPick(t.id) }));
  if (q.trim() && !topicByName(q)) S.spaces.forEach(sp => items.push({ sec: 'Créer', html: `+ Créer « <b>${esc(q.trim())}</b> »`, dot: sp.color, sub: `dans ${sp.name}`, run: () => { const t = newTopic(q.trim(), sp.id); S.topics.push(t); onPick(t.id); } }));
  return items;
}
function searchPalette() {
  openPalette({
    placeholder: 'Rechercher un sujet, une pensée… ou créer un sujet',
    source: q => {
      const items = topicItems(q, { onPick: id => { persist(); go('#/topic/' + id); } });
      const nq = norm(q.trim());
      if (nq.length > 1) {
        S.thoughts.filter(t => norm(t.text).includes(nq)).slice(0, 20).forEach(t => items.splice(items.findIndex(x => x.sec === 'Créer') >>> 0, 0, {
          sec: 'Pensées', html: `<span class="kdot k-${t.kind}" style="display:inline-block;margin:0 6px 0 0;vertical-align:middle"></span>${esc(trunc(t.text, 80))}`,
          sub: t.topicId ? topic(t.topicId)?.title : 'Boîte à pensées', run: () => focusThought(t.id)
        }));
        S.recordings.filter(r => norm(r.title + ' ' + (r.segs || []).map(s => s.text).join(' ')).includes(nq)).slice(0, 8).forEach(r => items.push({ sec: 'Enregistrements', label: '● ' + r.title, sub: fmtDate(r.created), run: () => { if (r.topicId) { pendingTab = 'recs'; if (view.id === r.topicId) { topicTab = 'recs'; renderMain(); } else go('#/topic/' + r.topicId); } else go('#/recordings'); } }));
      }
      if (!nq) [['Boîte à pensées', '#/inbox'], ['Réviser', '#/review'], ['Enregistrements', '#/recordings'], ['Réglages', '#/settings']].forEach(([l, h]) => items.push({ sec: 'Aller à', label: l, run: () => go(h) }));
      return items;
    }
  });
}
function pickTopic(cb, title = 'Déplacer vers…', onCancel) {
  openPalette({ placeholder: title + ' (tape pour filtrer ou créer)', onCancel, source: q => topicItems(q, { includeInbox: true, onPick: cb }) });
}
function focusThought(id) {
  const t = thought(id); if (!t) return;
  topicTab = 'structure';
  if (t.topicId && !(view.name === 'topic' && view.id === t.topicId)) pendingTab = 'structure';
  go(t.topicId ? '#/topic/' + t.topicId : '#/inbox');
  setTimeout(() => { const el = $(`.thought[data-id="${id}"]`); if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); } }, 60);
}

// ---------------------------------------------------------------- modal / toast
function modal(html) { $('#modal-box').innerHTML = html; $('#modal').hidden = false; const f = $('#modal-box input,#modal-box textarea'); f && f.focus(); }
function closeModal() { $('#modal').hidden = true; $('#modal-box').innerHTML = ''; }
function ask(title, value = '', okLabel = 'OK') {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><div class="field"><input id="ask-in" value="${esc(value)}"></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" id="ask-no">Annuler</button><button class="btn primary" id="ask-ok">${esc(okLabel)}</button></div>`);
    const inp = $('#ask-in'); inp.select();
    const done = v => { closeModal(); res(v); };
    $('#ask-ok').onclick = () => done(inp.value.trim() || null);
    $('#ask-no').onclick = () => done(null);
    inp.onkeydown = e => { if (e.key === 'Enter') done(inp.value.trim() || null); if (e.key === 'Escape') done(null); };
  });
}
function toast(msg, action, ms = 4500) {
  const el = document.createElement('div'); el.className = 'toast';
  el.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) { const b = document.createElement('button'); b.textContent = action.label; b.onclick = () => { action.run(); el.remove(); }; el.append(b); }
  $('#toasts').append(el); setTimeout(() => el.remove(), action ? Math.max(ms, 7000) : ms);
}

// ---------------------------------------------------------------- recording
const Rec = {
  active: false,
  async start() {
    if (this.active) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Micro indisponible : ouvre Memory en https (ou localhost) dans un navigateur récent');
    try { this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch { return toast('Accès au micro refusé — autorise-le dans la barre d’adresse'); }
    this.mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t)) || '';
    this.chunks = [];
    this.mr = new MediaRecorder(this.stream, this.mime ? { mimeType: this.mime, audioBitsPerSecond: 32000 } : {});
    this.mr.ondataavailable = e => e.data.size && this.chunks.push(e.data);
    this.mr.start(1000);
    Object.assign(this, { active: true, t0: now(), segs: [], interim: '', srOff: false, target: view.name === 'topic' ? view.id : null });
    this.startSR(); this.startMeter();
    $('#recbtn').classList.add('on'); $('#recpanel').hidden = false;
    $('#rp-target').textContent = '→ ' + (this.target ? topic(this.target)?.title : 'Boîte à pensées');
    this.timer = setInterval(() => { $('#rp-time').textContent = fmtDur(now() - this.t0); }, 500);
    this.paint();
  },
  startSR() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { this.srOff = true; return; }
    const r = new SR(); r.lang = CFG.lang; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    r.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) { const a = res[0], text = a.transcript.trim(); if (text) this.segs.push({ text, conf: a.confidence || null, t: now() - this.t0 }); }
        else interim += res[0].transcript;
      }
      this.interim = interim; this.paint();
    };
    r.onerror = e => { if (['not-allowed', 'service-not-allowed', 'language-not-supported'].includes(e.error)) { this.srOff = true; this.paint(); } };
    r.onend = () => { if (this.active && !this.srOff) setTimeout(() => { try { r.start(); } catch { } }, 150); };
    try { r.start(); } catch { this.srOff = true; }
    this.sr = r;
  },
  startMeter() {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)(), an = ac.createAnalyser();
      an.fftSize = 512; ac.createMediaStreamSource(this.stream).connect(an); this.ac = ac;
      const buf = new Uint8Array(an.fftSize);
      const loop = () => { if (!this.active) return; an.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); $('#rp-level').style.width = Math.min(100, m / 128 * 260) + '%'; requestAnimationFrame(loop); };
      loop();
    } catch { }
  },
  paint() {
    const el = $('#rp-text');
    el.innerHTML = this.segs.map(s => `<span class="seg ${s.conf && s.conf < .75 ? 'low' : ''}">${esc(s.text)}</span>`).join(' ') + (this.interim ? ` <span class="interim">${esc(this.interim)}</span>` : '');
    if (!this.segs.length && !this.interim) el.innerHTML = '<span class="muted">Je t’écoute…</span>';
    el.scrollTop = el.scrollHeight;
    $('#rp-note').textContent = this.srOff
      ? (CFG.apiKey ? 'Transcription en direct indisponible dans ce navigateur — l’audio sera transcrit en haute précision à la fin.' : 'Transcription en direct indisponible ici (utilise Chrome ou Edge) — l’audio est quand même enregistré. Ajoute une clé API pour la haute précision.')
      : (CFG.apiKey && CFG.autoHQ ? 'Aperçu en direct — une transcription haute précision remplacera ce texte à la fin.' : 'Aperçu en direct. Les passages surlignés sont incertains.');
  },
  async stop(save = true) {
    if (!this.active) return;
    this.active = false; clearInterval(this.timer);
    try { this.sr?.stop(); } catch { }
    const stopped = new Promise(r => this.mr.onstop = r); this.mr.stop(); await stopped;
    this.stream.getTracks().forEach(t => t.stop()); try { this.ac?.close(); } catch { }
    $('#recbtn').classList.remove('on'); $('#recpanel').hidden = true;
    if (!save) return toast('Enregistrement annulé');
    if (this.interim.trim()) this.segs.push({ text: this.interim.trim(), conf: null });
    const blob = new Blob(this.chunks, { type: (this.mime || 'audio/webm').split(';')[0] });
    const r = { id: uid(), topicId: this.target, title: (this.target ? topic(this.target)?.title + ' — ' : 'Enregistrement — ') + fmtDate(this.t0), created: this.t0, duration: now() - this.t0, segs: this.segs, source: 'browser', hasAudio: true };
    try { await AudioDB.put(r.id, blob); } catch { r.hasAudio = false; toast('Impossible de stocker l’audio sur cet appareil'); }
    S.recordings.push(r); commit();
    const where = r.topicId ? () => { pendingTab = 'recs'; if (view.name === 'topic' && view.id === r.topicId) { topicTab = 'recs'; renderMain(); } else go('#/topic/' + r.topicId); } : () => go('#/recordings');
    toast('Enregistrement sauvegardé', { label: 'Voir', run: where });
    if (CFG.autoHQ && CFG.apiKey && r.hasAudio) transcribeHQ(r.id);
  },
};

function vocabulary(topicId) {
  const tp = topicId && topic(topicId);
  const words = [];
  if (tp) { words.push(tp.title); if (tp.summary) words.push(tp.summary); thoughtsOf(tp.id).filter(t => t.kind === 'fait').forEach(t => words.push(t.text.split('::')[0])); }
  S.topics.filter(t => !tp || t.spaceId === tp.spaceId).forEach(t => words.push(t.title));
  return [...new Set(words.map(plain))].join(', ').slice(0, 600);
}
const splitSentences = text => (text.match(/[^.!?…]+[.!?…]*["»”]?/g) || []).map(s => s.trim()).filter(Boolean);

async function transcribeHQ(id) {
  const r = rec(id); if (!r) return;
  if (!CFG.apiKey) { toast('Ajoute une clé API pour activer la haute précision'); return go('#/settings'); }
  const blob = await AudioDB.get(id).catch(() => null);
  if (!blob) return toast('L’audio n’est pas sur cet appareil');
  if (blob.size > 25 * 1024 * 1024) return toast('Fichier > 25 Mo : trop long pour l’API (environ 1h40 max par enregistrement)');
  busyRecs.add(id); render();
  try {
    const ext = /mp4|m4a|aac/.test(blob.type) ? 'm4a' : /ogg/.test(blob.type) ? 'ogg' : /mpeg|mp3/.test(blob.type) ? 'mp3' : /wav/.test(blob.type) ? 'wav' : 'webm';
    const fd = new FormData();
    fd.append('file', blob, 'audio.' + ext);
    fd.append('model', CFG.apiModel);
    fd.append('language', CFG.lang.split('-')[0]);
    fd.append('response_format', 'json');
    const voc = vocabulary(r.topicId); if (voc) fd.append('prompt', voc);
    const res = await fetch(CFG.apiUrl.replace(/\/+$/, '') + '/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + CFG.apiKey }, body: fd });
    if (!res.ok) throw new Error(`${res.status} — ${(await res.text()).slice(0, 180)}`);
    const j = await res.json();
    const text = (j.text || '').trim();
    const r2 = rec(id); if (!r2) return;
    r2.segs = splitSentences(text).map(s => ({ text: s, conf: null }));
    r2.source = 'hq'; r2.model = CFG.apiModel;
    toast('Transcription haute précision terminée ✓', { label: 'Transformer en pensées', run: () => extractModal(id) });
  } catch (e) { toast('Échec de la transcription : ' + e.message, null, 9000); }
  busyRecs.delete(id); commit();
}

function extractModal(id) {
  const r = rec(id); if (!r) return;
  const units = (r.source === 'hq' ? r.segs.map(s => s.text) : splitSentences(r.segs.map(s => s.text).join('. ')));
  const opts = k => KIND_ORDER.map(x => `<option value="${x}" ${x === k ? 'selected' : ''}>${KINDS[x].one}</option>`).join('');
  const target = r.topicId;
  modal(`<h3>Transformer en pensées</h3><p class="muted small" style="margin-top:-6px">Coche les phrases importantes. Chacune deviendra une pensée dans <b id="ex-target-name">${esc(target ? topic(target)?.title : 'Boîte à pensées')}</b>. <button class="btn sm" id="ex-target">Changer</button></p>
    <div id="ex-list">${units.map((u, i) => { const p = parseLine(u); return `<div class="ex-row"><input type="checkbox" data-i="${i}"><div class="txt" contenteditable="true">${esc(u)}</div><select>${opts(p.kind)}</select></div>`; }).join('')}</div>
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" id="ex-all">Tout cocher</button><span class="grow"></span><button class="btn" id="ex-no">Annuler</button><button class="btn primary" id="ex-ok">Ajouter</button></div>`);
  let tid = target;
  $('#ex-target').onclick = () => {
    $('#modal').hidden = true;
    pickTopic(x => { tid = x; $('#modal').hidden = false; $('#ex-target-name').textContent = x ? topic(x)?.title : 'Boîte à pensées'; },
      'Ajouter les pensées dans…', () => { $('#modal').hidden = false; });
  };
  $('#ex-all').onclick = () => $$('#ex-list input').forEach(c => c.checked = true);
  $('#ex-no').onclick = closeModal;
  $('#ex-ok').onclick = () => {
    let n = 0;
    $$('#ex-list .ex-row').forEach(row => {
      if (!row.querySelector('input').checked) return;
      const text = row.querySelector('.txt').textContent.trim(); if (!text) return;
      const sid = tid ? topic(tid).spaceId : S.spaces[0].id; ensureLinks(text, sid);
      S.thoughts.push({ id: uid(), topicId: tid, text, kind: row.querySelector('select').value, done: false, created: now() + n++, updated: now(), recId: id });
    });
    if (tid) touchTopic(tid);
    closeModal(); commit(); toast(`${plural(n, 'pensée')} ajoutée${n > 1 ? 's' : ''}`);
  };
}

// ---------------------------------------------------------------- sync (Gist GitHub)
const Sync = {
  state: 'off', last: 0, timer: null, busy: false,
  label() {
    if (!CFG?.gistToken) return 'Données locales à ce navigateur';
    return { ok: `Synchronisé ${this.last ? new Date(this.last).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : ''}`, wait: 'Synchronisation…', err: '⚠ Échec de synchronisation', off: 'Synchro prête' }[this.state];
  },
  set(st) { this.state = st; const el = $('#sync-state'); if (el) el.textContent = this.label(); },
  schedule() { if (!CFG.gistToken) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.push(), 3000); },
  api(path, opts = {}) {
    return fetch('https://api.github.com' + path, { ...opts, headers: { Authorization: 'Bearer ' + CFG.gistToken, Accept: 'application/vnd.github+json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } })
      .then(async r => { if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 120)); return r.json(); });
  },
  async findGist() {
    for (let page = 1; page <= 5; page++) {
      const list = await this.api(`/gists?per_page=100&page=${page}`);
      const g = list.find(x => x.files && x.files['memory-data.json']);
      if (g) return g.id;
      if (list.length < 100) break;
    }
    return null;
  },
  async remote() {
    if (!CFG.gistId) { CFG.gistId = await this.findGist() || ''; saveCfg(); }
    if (!CFG.gistId) return null;
    const g = await this.api('/gists/' + CFG.gistId);
    const f = g.files['memory-data.json']; if (!f) return null;
    const txt = f.truncated ? await (await fetch(f.raw_url)).text() : f.content;
    return JSON.parse(txt);
  },
  async pull() {
    if (!CFG.gistToken || this.busy) return;
    this.busy = true; this.set('wait');
    try {
      const r = await this.remote();
      if (r && r.updatedAt > S.updatedAt) { S = r; persist(false); render(); toast('Données mises à jour depuis un autre appareil'); }
      else if (!r || r.updatedAt < S.updatedAt) { this.busy = false; return this.push(); }
      this.last = now(); this.set('ok');
    } catch (e) { console.warn(e); this.set('err'); }
    this.busy = false;
  },
  async push() {
    if (!CFG.gistToken) return;
    if (this.busy) return this.schedule();
    this.busy = true; this.set('wait');
    try {
      const files = { 'memory-data.json': { content: JSON.stringify(S) } };
      if (!CFG.gistId) CFG.gistId = await this.findGist() || '';
      if (CFG.gistId) await this.api('/gists/' + CFG.gistId, { method: 'PATCH', body: JSON.stringify({ files }) });
      else { const g = await this.api('/gists', { method: 'POST', body: JSON.stringify({ description: 'Memory — sauvegarde (privée)', public: false, files }) }); CFG.gistId = g.id; }
      saveCfg(); this.last = now(); this.set('ok');
    } catch (e) { console.warn(e); this.set('err'); }
    this.busy = false;
  },
};

// ---------------------------------------------------------------- export / import
function download(name, content, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function toMarkdown() {
  let md = `# Memory — export du ${new Date().toLocaleDateString('fr-FR')}\n\n`;
  const ib = inbox(); if (ib.length) md += `## Boîte à pensées\n\n${ib.map(t => `- ${t.text}`).join('\n')}\n\n`;
  for (const sp of S.spaces) {
    md += `# ${sp.name}\n\n`;
    for (const tp of S.topics.filter(t => t.spaceId === sp.id)) {
      md += `## ${tp.title}\n\n${tp.summary ? `> ${tp.summary}\n\n` : ''}`;
      for (const k of KIND_ORDER) {
        const l = thoughtsOf(tp.id).filter(t => t.kind === k);
        if (l.length) md += `### ${KINDS[k].label}\n\n${l.map(t => `- ${k === 'action' ? (t.done ? '[x] ' : '[ ] ') : ''}${t.text}`).join('\n')}\n\n`;
      }
      S.recordings.filter(r => r.topicId === tp.id).forEach(r => md += `### Transcription — ${r.title}\n\n${(r.segs || []).map(s => s.text).join(' ')}\n\n`);
    }
  }
  return md;
}

// ---------------------------------------------------------------- events
const actions = {
  palette: () => searchPalette(),
  'new-space': async () => { const n = await ask('Nom du nouvel espace', '', 'Créer'); if (!n) return; const sp = { id: uid(), name: n, color: SPACE_COLORS[S.spaces.length % SPACE_COLORS.length] }; S.spaces.push(sp); commit(); go('#/space/' + sp.id); },
  'rename-space': async () => { const sp = space(view.id); const n = await ask('Renommer l’espace', sp.name, 'Renommer'); if (n) { sp.name = n; commit(); } },
  'del-space': () => {
    const sp = space(view.id); if (S.spaces.length < 2) return toast('Il faut garder au moins un espace');
    const tps = S.topics.filter(t => t.spaceId === sp.id);
    if (!confirm(`Supprimer l’espace « ${sp.name} » ? Ses ${tps.length} sujets seront déplacés dans « ${S.spaces.find(s => s.id !== sp.id).name} ».`)) return;
    const dest = S.spaces.find(s => s.id !== sp.id); tps.forEach(t => t.spaceId = dest.id);
    S.spaces = S.spaces.filter(s => s !== sp); commit(); go('#/space/' + dest.id);
  },
  'new-topic': el => { el.blur?.(); const t = newTopic('', el.dataset.space || currentSpaceId()); S.topics.push(t); persist(); topicTab = 'structure'; go('#/topic/' + t.id); focusTitle(); },
  'new-sub': () => { const p = topic(view.id); const t = newTopic('', p.spaceId, p.id); S.topics.push(t); persist(); go('#/topic/' + t.id); focusTitle(); },
  tab: el => { topicTab = el.dataset.tab; renderMain(); },
  'topic-menu': () => {
    const tp = topic(view.id);
    modal(`<h3>${esc(tp.title || 'Sujet')}</h3>
      <div class="field"><label>Espace</label><select id="tm-space">${S.spaces.map(s => `<option value="${s.id}" ${s.id === tp.spaceId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Sujet parent</label><select id="tm-parent"><option value="">— aucun —</option>${S.topics.filter(t => t.id !== tp.id && !isDescendant(t.id, tp.id)).map(t => `<option value="${t.id}" ${t.id === tp.parentId ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></div>
      <div class="row"><button class="btn" id="tm-copy">Copier en Markdown</button><span class="grow"></span><button class="btn danger" id="tm-del">Supprimer le sujet</button><button class="btn primary" id="tm-ok">OK</button></div>`);
    $('#tm-ok').onclick = () => { tp.spaceId = $('#tm-space').value; tp.parentId = $('#tm-parent').value || null; if (tp.parentId) tp.spaceId = topic(tp.parentId).spaceId; closeModal(); commit(); };
    $('#tm-copy').onclick = () => { navigator.clipboard.writeText(`# ${tp.title}\n\n${tp.summary ? `> ${tp.summary}\n\n` : ''}` + KIND_ORDER.map(k => { const l = thoughtsOf(tp.id).filter(t => t.kind === k); return l.length ? `## ${KINDS[k].label}\n${l.map(t => '- ' + t.text).join('\n')}\n` : ''; }).join('\n')); toast('Copié'); };
    $('#tm-del').onclick = () => {
      const ths = thoughtsOf(tp.id);
      if (!confirm(`Supprimer « ${tp.title} » ? Ses ${ths.length} pensées retourneront dans la boîte à pensées.`)) return;
      const snap = JSON.stringify(S);
      ths.forEach(t => t.topicId = null); childrenOf(tp.id).forEach(c => c.parentId = tp.parentId);
      S.recordings.forEach(r => { if (r.topicId === tp.id) r.topicId = null; });
      S.topics = S.topics.filter(t => t !== tp); closeModal(); commit(); go('#/inbox');
      toast('Sujet supprimé', { label: 'Annuler', run: () => { S = JSON.parse(snap); commit(); go('#/topic/' + tp.id); } });
    };
  },
  'cycle-kind': (el, t) => { t.kind = KIND_ORDER[(KIND_ORDER.indexOf(t.kind) + 1) % KIND_ORDER.length]; t.done = false; t.updated = now(); commit(); },
  'toggle-done': (el, t) => { t.done = !t.done; t.updated = now(); commit(); },
  del: (el, t) => { const i = S.thoughts.indexOf(t); S.thoughts.splice(i, 1); commit(); toast('Pensée supprimée', { label: 'Annuler', run: () => { S.thoughts.splice(i, 0, t); commit(); } }); },
  move: (el, t) => pickTopic(id => { t.topicId = id; t.updated = now(); if (id) touchTopic(id); commit(); toast(`Rangé dans « ${id ? topic(id).title : 'Boîte à pensées'} »`); }),
  file: (el, t) => { const id = el.dataset.topic; t.topicId = id; t.updated = now(); touchTopic(id); commit(); toast(`Rangé dans « ${topic(id).title} »`, { label: 'Ouvrir', run: () => go('#/topic/' + id) }); },
  'file-new': async (el, t) => { const n = await ask('Nom du nouveau sujet', trunc(t.text, 40), 'Créer'); if (!n) return; const tp = topicByName(n) || newTopic(n, currentSpaceId()); if (!topic(tp.id)) S.topics.push(tp); t.topicId = tp.id; touchTopic(tp.id); commit(); },
  edit: (el, t) => editThought(t),
  reveal: () => { reviewRevealed = true; renderMain(); },
  grade: el => grade(+el.dataset.g),
  'review-all': () => { reviewQueue = S.thoughts.filter(reviewable).sort(() => Math.random() - .5).slice(0, 25).map(t => t.id); reviewRevealed = false; renderMain(); },
  hq: el => transcribeHQ(el.closest('[data-rec]').dataset.rec),
  extract: el => extractModal(el.closest('[data-rec]').dataset.rec),
  'rec-move': el => { const r = rec(el.closest('[data-rec]').dataset.rec); pickTopic(id => { r.topicId = id; commit(); }, 'Ranger l’enregistrement dans…'); },
  'rec-copy': el => { const r = rec(el.closest('[data-rec]').dataset.rec); navigator.clipboard.writeText((r.segs || []).map(s => s.text).join(' ')); toast('Transcription copiée'); },
  'rec-dl': async el => { const r = rec(el.closest('[data-rec]').dataset.rec); const b = await AudioDB.get(r.id); if (b) download(r.title.replace(/[^\w\- ]+/g, '_') + (/mp4/.test(b.type) ? '.m4a' : '.webm'), b); },
  'rec-del': el => { const r = rec(el.closest('[data-rec]').dataset.rec); if (!confirm(`Supprimer « ${r.title} » et son audio ?`)) return; S.recordings = S.recordings.filter(x => x !== r); AudioDB.del(r.id).catch(() => { }); commit(); },
  preset: el => { Object.assign(CFG, el.dataset.p === 'groq' ? { apiUrl: 'https://api.groq.com/openai/v1', apiModel: 'whisper-large-v3' } : { apiUrl: 'https://api.openai.com/v1', apiModel: 'gpt-4o-transcribe' }); saveCfg(); renderMain(); toast('Fournisseur configuré — colle ta clé API'); },
  'sync-now': () => Sync.pull(),
  export: () => download(`memory-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(S, null, 1), 'application/json'),
  'export-md': () => download(`memory-${new Date().toISOString().slice(0, 10)}.md`, toMarkdown(), 'text/markdown'),
};
function isDescendant(id, ancestor) { let t = topic(id), n = 0; while (t && n++ < 20) { if (t.parentId === ancestor) return true; t = topic(t.parentId); } return false; }
let wantTitleFocus = false;
function focusTitle() { wantTitleFocus = true; const h = $('.topic-title'); if (h && view.name === 'topic' && topic(view.id)?.title === '') { h.focus(); wantTitleFocus = false; } }

function editThought(t) {
  const card = $(`.thought[data-id="${t.id}"]`); if (!card) return;
  const body = card.querySelector('.t-text');
  body.outerHTML = `<textarea class="edit">${esc(t.text)}</textarea>`;
  card.draggable = false;
  const ta = card.querySelector('textarea.edit'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  const save = () => {
    const v = ta.value.trim();
    if (v && v !== t.text) { t.text = v; t.updated = now(); ensureLinks(v, t.topicId ? topic(t.topicId)?.spaceId : currentSpaceId()); }
    commit();
  };
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ta.onblur = null; save(); } if (e.key === 'Escape') { ta.onblur = null; render(); } };
  ta.onblur = save;
}

document.addEventListener('click', e => {
  const leaf = e.target.closest('[data-focus]'); if (leaf) { topicTab = 'structure'; renderMain(); return focusThought(leaf.dataset.focus); }
  const gt = e.target.closest('[data-goto]'); if (gt && !e.target.closest('a,button')) return go('#/topic/' + gt.dataset.goto);
  const el = e.target.closest('[data-act]');
  if (el && actions[el.dataset.act]) {
    e.preventDefault();
    const th = el.closest('.thought'); actions[el.dataset.act](el, th && thought(th.dataset.id));
  }
  if (e.target.closest('#sidebar a')) document.body.classList.remove('side-open');
});
document.addEventListener('dblclick', e => {
  const th = e.target.closest('.thought'); if (th && !e.target.closest('button,input,textarea,a')) editThought(thought(th.dataset.id));
});
$('#menubtn').onclick = () => document.body.classList.toggle('side-open');

// capture input
document.addEventListener('keydown', e => {
  if (e.target.id === 'capture' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    const v = e.target.value; if (!v.trim()) return;
    const tid = e.target.dataset.topic || null;
    const created = addThoughts(v, tid);
    e.target.value = ''; persist(); render();
    const c = $('#capture'); c && c.focus();
    if (created.length > 1) toast(`${created.length} pensées ajoutées`);
  }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'capture') {
    autosize();
    const lines = t.value.split('\n').filter(l => l.trim());
    const p = $('#kind-preview');
    if (!lines.length) p.textContent = '';
    else if (lines.length > 1) p.textContent = `${lines.length} pensées`;
    else { const k = parseLine(lines[0]).kind; p.innerHTML = `<span class="kdot k-${k}" style="display:inline-block;margin:0 5px -1px 0;width:10px;height:10px"></span>${KINDS[k].one}`; }
  }
  if (t.dataset.cfg) { CFG[t.dataset.cfg] = t.type === 'checkbox' ? t.checked : t.value.trim(); saveCfg(); if (t.dataset.cfg === 'gistToken' && !t.value) { CFG.gistId = ''; saveCfg(); } }
  if (t.dataset.recTitle) { const r = rec(t.dataset.recTitle); if (r) { r.title = t.value; persist(); } }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.dataset.cfg) { CFG[t.dataset.cfg] = t.type === 'checkbox' ? t.checked : t.value.trim(); saveCfg(); if (t.dataset.cfg === 'gistToken' && CFG.gistToken) Sync.pull(); }
  if (t.id === 'import-file' && t.files[0]) {
    try {
      const d = JSON.parse(await t.files[0].text()); if (!Array.isArray(d.spaces)) throw 0;
      if (!confirm('Remplacer toutes les données actuelles par cette sauvegarde ?')) return;
      S = d; commit(); toast('Sauvegarde importée');
    } catch { toast('Fichier invalide'); }
  }
  if (t.id === 'audio-import' && t.files[0]) {
    const f = t.files[0];
    const r = { id: uid(), topicId: null, title: f.name.replace(/\.[^.]+$/, ''), created: now(), duration: 0, segs: [], source: 'import', hasAudio: true };
    await AudioDB.put(r.id, f);
    const a = new Audio(URL.createObjectURL(f)); a.onloadedmetadata = () => { if (isFinite(a.duration)) { r.duration = a.duration * 1000; persist(); render(); } };
    S.recordings.push(r); commit();
    if (CFG.apiKey) transcribeHQ(r.id); else toast('Audio importé — ajoute une clé API pour le transcrire');
  }
});
document.addEventListener('focusout', e => {
  const t = e.target;
  if (t.dataset?.field && view.name === 'topic') {
    const tp = topic(view.id); if (!tp) return;
    const v = t.textContent.trim();
    if (t.dataset.field === 'title') {
      if (!v && !thoughtsOf(tp.id).length && !tp.summary) { S.topics = S.topics.filter(x => x !== tp); persist(); return go('#/space/' + tp.spaceId); }
      const old = tp.title, nv = v || 'Sans titre';
      if (nv !== old) {
        if (old) S.thoughts.forEach(th => { th.text = th.text.replace(/\[\[([^\]]+)\]\]/g, (m, n) => norm(n.trim()) === norm(old) ? `[[${nv}]]` : m); });
        tp.title = nv; tp.updated = now(); commit();
      }
    } else if (v !== (tp.summary || '')) { tp.summary = v; tp.updated = now(); persist(); renderSidebar(); }
  }
  if (t.dataset?.recText) {
    const r = rec(t.dataset.recText); const v = t.innerText.trim();
    const old = (r.segs || []).map(s => s.text).join(' ');
    if (r && v !== old) { r.segs = splitSentences(v).map(s => ({ text: s, conf: null })); r.edited = true; persist(); }
  }
});
document.addEventListener('keydown', e => {
  if (e.target.dataset?.field === 'title' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); const c = $('#capture'); c && c.focus(); }
  if (e.target.dataset?.field === 'summary' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.target.blur(); }
});

// global shortcuts
document.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'k') { e.preventDefault(); return pal ? closePalette() : searchPalette(); }
  if (e.altKey && (k === 'r' || e.code === 'KeyR')) { e.preventDefault(); return Rec.active ? Rec.stop() : Rec.start(); }
  if (e.altKey && (k === 'n' || e.code === 'KeyN')) {
    e.preventDefault();
    const c = $('#capture'); if (c) return c.focus();
    return go('#/inbox'), setTimeout(() => $('#capture')?.focus(), 50);
  }
  if (pal) {
    if (e.key === 'Escape') closePalette();
    else if (e.key === 'ArrowDown') { e.preventDefault(); pal.sel = Math.min(pal.sel + 1, pal.items.length - 1); palRefresh(); $('.pal-item.sel')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pal.sel = Math.max(pal.sel - 1, 0); palRefresh(); $('.pal-item.sel')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { e.preventDefault(); palRun(pal.sel); }
    return;
  }
  if (e.key === 'Escape' && !$('#modal').hidden) return closeModal();
  const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable;
  if (!typing && view.name === 'review' && e.key === ' ') { e.preventDefault(); if (!reviewRevealed) actions.reveal(); }
  if (!typing && view.name === 'review' && reviewRevealed && ['1', '2', '3'].includes(e.key)) grade(+e.key - 1);
});
$('#pal-input').addEventListener('input', () => { pal.sel = 0; palRefresh(); });
$('#pal-list').addEventListener('mousedown', e => { const it = e.target.closest('.pal-item'); if (it) { e.preventDefault(); palRun(+it.dataset.i); } });
$('#palette').addEventListener('mousedown', e => { if (e.target.id === 'palette') closePalette(); });
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') closeModal(); });

// drag & drop
let dragId = null;
document.addEventListener('dragstart', e => {
  const th = e.target.closest?.('.thought'); if (!th) return;
  dragId = th.dataset.id; th.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', thought(dragId)?.text || '');
});
document.addEventListener('dragend', () => { dragId = null; $$('.dragging,.drop-hover').forEach(x => x.classList.remove('dragging', 'drop-hover')); });
document.addEventListener('dragover', e => {
  const z = dragId && e.target.closest('[data-drop]'); if (!z) return;
  e.preventDefault(); $$('.drop-hover').forEach(x => x !== z && x.classList.remove('drop-hover')); z.classList.add('drop-hover');
});
document.addEventListener('drop', e => {
  const z = dragId && e.target.closest('[data-drop]'); if (!z) return;
  e.preventDefault();
  const t = thought(dragId); const [type, val] = z.dataset.drop.split(':');
  if (type === 'kind') { if (t.kind !== val) { t.kind = val; t.done = false; } }
  else if (type === 'topic') { t.topicId = val; touchTopic(val); toast(`Rangé dans « ${topic(val).title} »`); }
  else if (type === 'inbox') t.topicId = null;
  t.updated = now(); dragId = null; commit();
});

$('#recbtn').onclick = () => Rec.active ? Rec.stop() : Rec.start();
$('#rp-stop').onclick = () => Rec.stop(true);
$('#rp-cancel').onclick = () => { if (confirm('Annuler et jeter cet enregistrement ?')) Rec.stop(false); };
window.addEventListener('beforeunload', e => { if (Rec.active) { e.preventDefault(); e.returnValue = ''; } });

function autosize() { const c = $('#capture'); if (c) { c.style.height = 'auto'; c.style.height = c.scrollHeight + 'px'; } }

// ---------------------------------------------------------------- routing & boot
let routed = null;
function go(h) { if (location.hash !== h) history.pushState(null, '', h); routed = null; route(); }
function route() {
  if (routed === location.hash) return;
  routed = location.hash;
  const [, name = 'inbox', id = null] = location.hash.replace(/^#/, '').split('/');
  if (name === 'topic' && id !== view.id) { topicTab = pendingTab || 'structure'; pendingTab = null; }
  if (view.name === 'topic' && (name !== 'topic' || id !== view.id)) {
    const old = topic(view.id);
    if (old && !old.title.trim() && !old.summary && !thoughtsOf(old.id).length && !childrenOf(old.id).length) { S.topics = S.topics.filter(t => t !== old); persist(); }
  }
  if (name === 'review' && view.name !== 'review') { reviewQueue = null; reviewRevealed = false; }
  view = { name, id };
  render();
  $('#main').scrollTop = 0;
}
window.addEventListener('hashchange', route);
window.addEventListener('popstate', route);
window.addEventListener('focus', () => { if (CFG.gistToken && now() - Sync.last > 60e3) Sync.pull(); });
window.addEventListener('storage', e => { if (e.key === KEY) { load(); render(); } });

load();
route();
if (CFG.gistToken) Sync.pull();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
