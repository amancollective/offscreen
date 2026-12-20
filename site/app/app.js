// The Offscreen app. It talks to the Offscreen server, which keeps the projects,
// calls OpenAI and Pexels with your keys and builds the videos with ffmpeg. On
// GitHub Pages (or with #demo) it shows a made-up project, and nothing leaves the page.
const $ = (id) => document.getElementById(id);
const DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || location.hash === '#demo' || sessionStorage.getItem('offscreen:demo') === '1';
if (location.hash === '#demo') { sessionStorage.setItem('offscreen:demo', '1'); history.replaceState(null, '', '#projects'); }
const MOOD_NAMES = { calm: 'Calm narrator', upbeat: 'Upbeat explainer', deep: 'Deep documentary', plain: 'No style' };
const FORMAT_NAMES = { landscape: '16:9', portrait: 'vertical' };

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
  return e;
}
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 5000); }
const showError = (id, msg) => { $(id).textContent = msg || ''; $(id).hidden = !msg; };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function clock(sec) { const s = Math.round(sec); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

// ----- talking to the server -----
class ApiError extends Error { constructor(msg, status, body) { super(msg); this.status = status; this.body = body; } }
const server = {
  async call(path, { method = 'GET', body, raw, headers = {} } = {}) {
    let res;
    try {
      res = await fetch(path, { method, credentials: 'same-origin', headers: { ...(method !== 'GET' ? { 'X-Offscreen': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    } catch { throw new ApiError('Offscreen isn\'t answering. Is the server running?', 0, {}); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(j.error || `Something went wrong (${res.status}).`, res.status, j);
    return j;
  },
  file(path, file) { return this.call(path, { method: 'POST', raw: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) } }); },
  state() { return this.call('../api/state'); },
  addProject(body) { return this.call('../api/projects', { method: 'POST', body }); },
  saveProject(id, body) { return this.call(`../api/projects/${id}`, { method: 'PUT', body }); },
  removeProject(id) { return this.call(`../api/projects/${id}`, { method: 'DELETE' }); },
  saveScript(id, script) { return this.call(`../api/projects/${id}/script`, { method: 'PUT', body: { script } }); },
  speakAll(id) { return this.call(`../api/projects/${id}/voice`, { method: 'POST' }); },
  footageAll(id) { return this.call(`../api/projects/${id}/footage`, { method: 'POST' }); },
  exportVideo(id, format) { return this.call(`../api/projects/${id}/export`, { method: 'POST', body: { format } }); },
  addMusic(id, file) { return this.file(`../api/projects/${id}/music`, file); },
  removeMusic(id) { return this.call(`../api/projects/${id}/music`, { method: 'DELETE' }); },
  saveScene(id, body) { return this.call(`../api/scenes/${id}`, { method: 'PUT', body }); },
  uploadAudio(id, file) { return this.file(`../api/scenes/${id}/audio`, file); },
  removeAudio(id) { return this.call(`../api/scenes/${id}/audio`, { method: 'DELETE' }); },
  uploadVisual(id, file) { return this.file(`../api/scenes/${id}/visual`, file); },
  search(id, query) { return this.call(`../api/scenes/${id}/search`, { method: 'POST', body: { query } }); },
  pick(id, clip) { return this.call(`../api/scenes/${id}/pick`, { method: 'POST', body: { id: clip } }); },
  saveSettings(body) { return this.call('../api/settings', { method: 'PUT', body }); },
  login(password) { return this.call('../api/login', { method: 'POST', body: { password } }); },
  thumbUrl: (s) => `../api/scenes/${s.id}/thumb?v=${encodeURIComponent(s.visual?.credit?.id ?? s.visual?.ext ?? '')}`,
  resultUrl: (r) => `../api/thumb?url=${encodeURIComponent(r.thumb)}`,
  audioUrl: (s) => `../api/scenes/${s.id}/audio`,
  videoUrl: (p, f, download) => `../api/projects/${p.id}/video/${f}${download ? '?download' : ''}`,
  srtUrl: (p, f) => `../api/projects/${p.id}/srt/${f}`,
  creditsUrl: (p) => `../api/projects/${p.id}/credits`,
};

// ----- the demo -----
function demoBackend() {
  let n = 0;
  const id = () => `demo${String(++n).padStart(8, '0')}`;
  const LINES = [['Every night, a city tells you where people live.', 'night city people', 1], ['Follow the lights and you\'ll find the roads.', 'follow lights roads', 2], ['Out past the edge, the dark takes over.', 'past edge dark', 3], ['And above it all, the stars were there first.', 'above stars', 4]];
  const scene = ([text, query, art]) => ({ id: id(), text, query, audio: { source: 'openai', duration: text.length / 15, voice: 'onyx', mood: 'calm' }, visual: { source: 'pexels', kind: 'video', art, credit: { id: `demo-${art}`, by: 'Made-up footage', pageUrl: '#' } }, results: [] });
  const p = { id: id(), title: 'Why cities glow (example)', format: 'landscape', voice: 'onyx', mood: 'calm', captionStyle: 'bold', accent: '#FF7EB6', handle: '@nightcities', musicVolume: 0.12, music: null, job: null, exports: {}, scenes: LINES.map(scene) };
  const s = {
    projects: [p],
    settings: { hasOpenAI: true, hasPexels: true, openaiFromServer: false, pexelsFromServer: false, ttsModel: 'gpt-4o-mini-tts', monthlyCharacters: 200000, voice: 'onyx', mood: 'calm', captionStyle: 'bold', accent: '#FF7EB6', handle: '@nightcities', charactersLeft: 187420 },
    voices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'], moods: ['calm', 'upbeat', 'deep', 'plain'],
    styles: { bold: 'Bold', boxed: 'Boxed', minimal: 'Minimal' }, formats: { landscape: '16:9', portrait: 'Vertical' }, ffmpeg: true, setup: { passwordSet: false },
  };
  const find = (sid) => { for (const pr of s.projects) { const sc = pr.scenes.find((x) => x.id === sid); if (sc) return { p: pr, sc }; } return null; };
  const ok = (x = { ok: true }) => Promise.resolve(JSON.parse(JSON.stringify(x)));
  const no = (msg) => Promise.reject(new ApiError(msg, 400, {}));
  const later = (pr, kind, fn) => { pr.job = { kind, status: 'working' }; setTimeout(() => { fn(); pr.job = { kind, status: 'done' }; }, 1000); return ok({ job: pr.job }); };
  return {
    state: () => ok(s),
    addProject(b) {
      const lines = String(b.script).split('\n').map((l) => l.trim()).filter(Boolean);
      if (!lines.length) return no('Paste a script first: one scene a line.');
      const pr = { ...JSON.parse(JSON.stringify(p)), id: id(), title: b.title || lines[0].slice(0, 60), format: b.format, job: null, exports: {}, scenes: lines.map((t, i) => ({ id: id(), text: t, query: t.toLowerCase().split(' ').filter((w) => w.length > 4).slice(0, 3).join(' '), audio: null, visual: null, results: [], art: (i % 4) + 1 })) };
      s.projects.unshift(pr);
      return ok({ project: pr });
    },
    saveProject(pid, b) { const pr = s.projects.find((x) => x.id === pid); Object.assign(pr, b); return ok({ project: pr }); },
    removeProject(pid) { if (s.projects.length < 2) return no('The demo project stays, so there\'s something to look at.'); s.projects = s.projects.filter((x) => x.id !== pid); return ok(); },
    saveScript(pid, script) {
      const pr = s.projects.find((x) => x.id === pid);
      const lines = script.split('\n').map((l) => l.trim()).filter(Boolean);
      pr.scenes = lines.map((t, i) => pr.scenes.find((x) => x.text === t) ?? { id: id(), text: t, query: '', audio: null, visual: null, results: [], art: (i % 4) + 1 });
      return ok({ project: pr });
    },
    speakAll(pid) { const pr = s.projects.find((x) => x.id === pid); return later(pr, 'voice', () => { for (const sc of pr.scenes) if (!sc.audio || sc.audio.stale) sc.audio = { source: 'openai', duration: sc.text.length / 15 }; }); },
    footageAll(pid) { const pr = s.projects.find((x) => x.id === pid); return later(pr, 'footage', () => { pr.scenes.forEach((sc, i) => { if (!sc.visual) sc.visual = { source: 'pexels', kind: 'video', art: sc.art ?? (i % 4) + 1, credit: { id: `demo-${i}`, by: 'Made-up footage' } }; }); }); },
    exportVideo: () => no('Exporting is off in the demo. Run your own Offscreen to make the video.'),
    addMusic: () => no('In the demo you can\'t add music.'),
    removeMusic: () => ok(),
    saveScene(sid, b) { Object.assign(find(sid).sc, b); return ok(); },
    uploadAudio: () => no('In the demo you can\'t add recordings.'),
    removeAudio(sid) { find(sid).sc.audio = null; return ok(); },
    uploadVisual: () => no('In the demo you can\'t add your own footage.'),
    search(sid) { const sc = find(sid).sc; sc.results = [1, 2, 3, 4].map((a) => ({ id: `demo-r${a}`, art: a, by: 'Made-up footage' })); return ok({ results: sc.results }); },
    pick(sid, rid) { const sc = find(sid).sc; const r = sc.results.find((x) => x.id === rid); sc.visual = { source: 'pexels', kind: 'video', art: r.art, credit: { id: r.id, by: r.by } }; return ok({ visual: sc.visual }); },
    saveSettings(b) { Object.assign(s.settings, b); return ok(); },
    login: () => ok(),
    thumbUrl: (sc) => `../demo/scene-${sc.visual?.art ?? 1}.svg`,
    resultUrl: (r) => `../demo/scene-${r.art}.svg`,
    audioUrl: () => null,
    videoUrl: () => '#', srtUrl: () => '#', creditsUrl: () => '#',
    demo: true,
  };
}
const api = DEMO ? demoBackend() : server;

// ----- state -----
let S = null;
let selected = localStorage.getItem('offscreen:selected') || '';
let creating = false;
let pollTimer = null;
const project = () => S?.projects.find((p) => p.id === selected) ?? S?.projects[0] ?? null;
const working = (j) => j && (j.status === 'queued' || j.status === 'working');

async function refresh() {
  clearTimeout(pollTimer);
  try { S = await api.state(); } catch (e) {
    if (e.status === 401) return showSignin(e.body?.passwordSet);
    $('offline').hidden = false;
    for (const t of TABS) $(t).hidden = true;
    return;
  }
  $('signin').hidden = true;
  $('offline').hidden = true;
  render();
  if (S.projects.some((p) => working(p.job))) pollTimer = setTimeout(refresh, DEMO ? 400 : 2500);
}
function showSignin(passwordSet) {
  for (const t of TABS) $(t).hidden = true;
  $('signin').hidden = false;
  if (!passwordSet) showError('signin-error', 'Offscreen only opens on the computer it runs on until a password is set. Set OFFSCREEN_PASSWORD on the server to use it from here.');
}
$('signin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api.login($('password').value); $('password').value = ''; showError('signin-error', ''); await refresh(); } catch (err) { showError('signin-error', err.message); }
});
window.addEventListener('hashchange', () => { if (location.hash === '#demo') location.reload(); });

const TABS = ['projects', 'settings'];
function showTab() {
  if (!S) return;
  const tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'projects';
  for (const t of TABS) $(t).hidden = t !== tab;
  for (const a of document.querySelectorAll('#tabs a')) { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
}
window.addEventListener('hashchange', showTab);

function render() {
  $('left').textContent = `${S.settings.charactersLeft.toLocaleString()} voice-over characters left this month`;
  renderProjects();
  renderSettings();
  showTab();
}

// ----- projects -----
function renderProjects() {
  const cur = project();
  $('project-list').replaceChildren(...S.projects.map((p) => el('li', {}, el('button', { type: 'button', 'aria-current': p === cur && !creating ? 'true' : 'false', onclick: () => { selected = p.id; creating = false; localStorage.setItem('offscreen:selected', p.id); renderProjects(); } },
    p.title, el('small', { text: `${p.scenes.length} scenes · ${FORMAT_NAMES[p.format]}` })))));
  $('new-form').hidden = !creating;
  $('project').hidden = creating || !cur;
  $('empty').hidden = creating || Boolean(cur);
  if (!cur || creating) return;
  renderProject(cur);
}

const jobWords = {
  voice: { working: 'Making the voice-over, one scene at a time.', failed: 'The voice-over didn\'t work' },
  footage: { working: 'Finding footage on Pexels for each scene.', failed: 'Finding footage didn\'t work' },
  export: { working: 'Building the video. This takes a minute or two for a short video.', failed: 'Exporting didn\'t work' },
};
function renderProject(p) {
  const st = S.settings;
  const total = p.scenes.reduce((t, s) => t + (s.audio ? s.audio.duration + 0.4 : 0), 0);
  const voiced = p.scenes.filter((s) => s.audio && !s.audio.stale).length;
  const withFootage = p.scenes.filter((s) => s.visual).length;
  $('p-title').textContent = p.title;
  $('p-meta').textContent = `${p.scenes.length} scenes · ${FORMAT_NAMES[p.format]}${voiced === p.scenes.length ? ` · about ${clock(total)} long` : ''}`;
  const j = p.job;
  const jp = $('p-job');
  if (!j || (j.status === 'done' && j.kind !== 'footage')) jp.hidden = true;
  else {
    jp.hidden = false;
    jp.className = `job ${j.status}`;
    const w = jobWords[j.kind] ?? {};
    jp.textContent = j.status === 'failed' ? `${w.failed}: ${j.error}` : j.status === 'done' ? (j.missing ? `Found footage for ${j.found} scenes. ${j.missing} found nothing: try other search words.` : `Found footage for ${j.found} scene${j.found === 1 ? '' : 's'}.`) : `${w.working}${j.progress ? ` ${cap(j.progress)} done.` : ''}`;
  }
  const busy = working(j);
  // Voice
  $('p-voice').replaceChildren(...S.voices.map((v) => el('option', { value: v, selected: v === p.voice }, cap(v))));
  $('p-mood').replaceChildren(...S.moods.map((m) => el('option', { value: m, selected: m === p.mood }, MOOD_NAMES[m] ?? m)));
  const need = p.scenes.filter((s) => !s.audio || (s.audio.source === 'openai' && s.audio.stale));
  const chars = need.reduce((n, s) => n + s.text.length, 0);
  $('p-speak').disabled = busy || !st.hasOpenAI || !need.length;
  $('p-speak').textContent = need.length && need.length < p.scenes.length ? `Make the voice-over for ${need.length} scene${need.length === 1 ? '' : 's'}` : 'Make the voice-over';
  $('voice-lead').textContent = !st.hasOpenAI ? 'Add your OpenAI key in Settings for an AI voice, or record your own voice for each scene below.'
    : need.length ? `${voiced} of ${p.scenes.length} scenes have a voice-over. Making the rest uses ${chars.toLocaleString()} of your ${st.charactersLeft.toLocaleString()} characters left this month.` : 'Every scene has its voice-over. Play any scene to check it, or record your own instead.';
  // Scenes
  $('p-footage').disabled = busy || !st.hasPexels || withFootage === p.scenes.length;
  $('scenes-lead').textContent = !st.hasPexels ? 'Add your free Pexels key in Settings to find footage, or upload your own for each scene.' : `${withFootage} of ${p.scenes.length} scenes have footage. Search again or upload your own to swap any scene.`;
  $('scenes').replaceChildren(...p.scenes.map((s, i) => sceneCard(p, s, i, busy)));
  // Look and export
  radios($('p-style'), 'pstyle', { ...S.styles, none: 'None' }, p.captionStyle, async (v) => saveProject(p, { captionStyle: v }));
  $('p-accent').value = p.accent;
  $('p-handle').value = p.handle;
  $('music-name').textContent = p.music ? `: ${p.music.name}` : '';
  $('music-remove').hidden = !p.music;
  $('music-volume-row').hidden = !p.music;
  $('music-volume').value = p.musicVolume;
  const ready = voiced === p.scenes.length && withFootage === p.scenes.length;
  for (const b of document.querySelectorAll('[data-export]')) { b.disabled = busy || !p.scenes.every((s) => s.audio) || withFootage < p.scenes.length; b.title = ready ? '' : 'Every scene needs a voice-over and footage first'; }
  $('exports').replaceChildren(...Object.entries(p.exports).map(([f, e]) => el('div', { class: 'export' },
    el('div', { class: 'split' }, el('b', { text: `${cap(FORMAT_NAMES[f])} video` }),
      el('span', { class: `status ${e.status === 'done' ? (e.stale ? 'stale' : 'done') : e.status}`, text: e.status === 'done' ? (e.stale ? 'Changed since it was exported' : `Ready, ${clock(e.duration)} long`) : e.status === 'failed' ? `Didn't work: ${e.error}` : 'Building' })),
    e.status === 'done' && !api.demo ? el('video', { src: api.videoUrl(p, f), controls: true, preload: 'metadata' }) : null,
    e.status === 'done' ? el('div', { class: 'row' }, el('a', { class: 'btn small primary', href: api.videoUrl(p, f, true), download: '' }, 'Download the video'), el('a', { class: 'btn small', href: api.srtUrl(p, f), download: '' }, 'Captions file')) : null)));
  $('credits').href = api.creditsUrl(p);
}

function radios(box, name, options, value, onPick) {
  box.querySelectorAll('label').forEach((l) => l.remove());
  for (const [k, n] of Object.entries(options)) box.append(el('label', {}, el('input', { type: 'radio', name, value: k, checked: k === value, onchange: () => onPick?.(k) }), ` ${n}`));
}
async function saveProject(p, body) { try { await api.saveProject(p.id, body); await refresh(); } catch (e) { toast(e.message); } }

function sceneCard(p, s, i, busy) {
  const portrait = p.format === 'portrait';
  const voice = !s.audio ? el('span', { class: 'voice-line none', text: 'No voice-over yet' })
    : el('span', { class: `voice-line ${s.audio.stale ? 'stale' : 'ok'}`, text: `${s.audio.source === 'upload' ? 'Your recording' : 'AI voice'}, ${s.audio.duration.toFixed(1)} seconds${s.audio.stale ? (s.audio.source === 'upload' ? ', recorded before the words changed' : ', in the old voice') : ''}` });
  const audioEl = s.audio && api.audioUrl(s) ? el('audio', { src: api.audioUrl(s), controls: true, preload: 'none' }) : null;
  const resultsBox = el('div', { class: `results${portrait ? ' portrait' : ''}`, hidden: !s.results?.length },
    (s.results ?? []).map((r) => el('button', { type: 'button', title: `Use this clip, by ${r.by}`, onclick: async (e) => {
      e.currentTarget.disabled = true;
      try { await api.pick(s.id, r.id); await refresh(); } catch (err) { toast(err.message); e.currentTarget.disabled = false; }
    } }, el('img', { src: api.resultUrl(r), alt: `Clip by ${r.by}`, loading: 'lazy' }))));
  const query = el('input', { value: s.query ?? '', maxlength: '100', 'aria-label': `Search words for scene ${i + 1}` });
  const search = async () => {
    if (!S.settings.hasPexels) { toast('Add your Pexels key in Settings first.'); return; }
    try { const { results } = await api.search(s.id, query.value); if (!results.length) toast('Nothing on Pexels for those words. Try simpler ones.'); await refresh(); } catch (e) { toast(e.message); }
  };
  return el('li', { class: 'scene' },
    el('div', { class: `pic${portrait ? ' portrait' : ''}` },
      s.visual ? el('img', { src: api.thumbUrl(s), alt: `Footage for scene ${i + 1}` }) : el('span', { text: 'No footage yet' }),
      el('span', { class: 'tag', text: `Scene ${i + 1}` }),
      s.visual && p.captionStyle !== 'none' ? el('span', { class: 'cap', text: s.text.split(' ').slice(0, 4).join(' ') }) : null),
    el('div', { class: 'bits' },
      el('textarea', { 'aria-label': `Words for scene ${i + 1}`, rows: '2', disabled: busy, onchange: async (e) => { try { await api.saveScene(s.id, { text: e.target.value }); await refresh(); } catch (err) { toast(err.message); } } }, s.text),
      el('div', { class: 'row' }, voice, audioEl,
        el('label', { class: 'btn small file-btn' }, s.audio?.source === 'upload' ? 'Record again' : 'Use my recording', el('input', { type: 'file', accept: 'audio/*', onchange: async (e) => { const f = e.target.files[0]; if (!f) return; try { await api.uploadAudio(s.id, f); await refresh(); toast('Recording added.'); } catch (err) { toast(err.message); } } })),
        s.audio ? el('button', { class: 'btn small', type: 'button', onclick: async () => { try { await api.removeAudio(s.id); await refresh(); } catch (e) { toast(e.message); } } }, 'Remove voice') : null),
      el('div', { class: 'row nowrap' }, query, el('button', { class: 'btn small', type: 'button', onclick: search }, 'Search Pexels'),
        el('label', { class: 'btn small file-btn' }, 'Upload footage', el('input', { type: 'file', accept: 'video/*,image/jpeg,image/png,image/webp', onchange: async (e) => { const f = e.target.files[0]; if (!f) return; try { await api.uploadVisual(s.id, f); await refresh(); toast('Footage added.'); } catch (err) { toast(err.message); } } }))),
      resultsBox,
      s.visual?.credit ? el('span', { class: 'credit' }, `Video by ${s.visual.credit.by} on Pexels`) : s.visual ? el('span', { class: 'credit', text: s.visual.kind === 'image' ? 'Your picture, with a slow zoom' : 'Your footage' }) : null));
}

$('new').addEventListener('click', () => { creating = true; renderProjects(); $('new-title').focus(); });
$('new-cancel').addEventListener('click', () => { creating = false; renderProjects(); });
$('new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const format = document.querySelector('input[name=newformat]:checked').value;
  try {
    const { project: p } = await api.addProject({ title: $('new-title').value, script: $('new-script').value, format });
    selected = p.id; localStorage.setItem('offscreen:selected', p.id); creating = false;
    $('new-title').value = ''; $('new-script').value = ''; showError('new-error', '');
    await refresh();
  } catch (err) { showError('new-error', err.message); }
});
$('p-rename').addEventListener('click', async () => { const p = project(); const t = prompt('New title for this video', p.title); if (t && t.trim()) await saveProject(p, { title: t.trim() }); });
$('p-remove').addEventListener('click', async () => {
  const p = project();
  if (!confirm(`Remove ${p.title}, its voice-over, footage and videos? This can't be undone.`)) return;
  try { await api.removeProject(p.id); selected = ''; await refresh(); } catch (e) { toast(e.message); }
});
$('p-voice').addEventListener('change', (e) => saveProject(project(), { voice: e.target.value }));
$('p-mood').addEventListener('change', (e) => saveProject(project(), { mood: e.target.value }));
$('p-speak').addEventListener('click', async () => { try { await api.speakAll(project().id); await refresh(); } catch (e) { toast(e.message); } });
$('p-footage').addEventListener('click', async () => { try { await api.footageAll(project().id); await refresh(); } catch (e) { toast(e.message); } });
$('p-edit-script').addEventListener('click', () => { $('script').value = project().scenes.map((s) => s.text).join('\n'); $('script-form').hidden = false; $('script').focus(); });
$('script-cancel').addEventListener('click', () => { $('script-form').hidden = true; });
$('script-form').addEventListener('submit', async (e) => { e.preventDefault(); try { await api.saveScript(project().id, $('script').value); $('script-form').hidden = true; await refresh(); } catch (err) { toast(err.message); } });
$('p-accent').addEventListener('change', (e) => saveProject(project(), { accent: e.target.value }));
$('p-handle').addEventListener('change', (e) => saveProject(project(), { handle: e.target.value }));
$('music-volume').addEventListener('change', (e) => saveProject(project(), { musicVolume: Number(e.target.value) }));
$('music-file').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { await api.addMusic(project().id, f); await refresh(); toast('Music added.'); } catch (err) { toast(err.message); } });
$('music-remove').addEventListener('click', async () => { try { await api.removeMusic(project().id); await refresh(); } catch (e) { toast(e.message); } });
for (const b of document.querySelectorAll('[data-export]')) b.addEventListener('click', async () => { try { await api.exportVideo(project().id, b.dataset.export); await refresh(); } catch (e) { toast(e.message); } });
for (const id of ['credits']) $(id).addEventListener('click', (e) => { if (api.demo) { e.preventDefault(); toast('Downloads are off in the demo.'); } });

// ----- settings -----
function renderSettings() {
  if (document.activeElement && $('settings-form').contains(document.activeElement)) return;
  const st = S.settings;
  for (const [k, has, fromServer, saved, remove] of [['openai-key', st.hasOpenAI, st.openaiFromServer, 'openai-saved', 'openai-remove'], ['pexels-key', st.hasPexels, st.pexelsFromServer, 'pexels-saved', 'pexels-remove']]) {
    $(k).value = '';
    $(k).disabled = fromServer;
    $(k).placeholder = fromServer ? 'Set on the server' : has ? 'Saved. Type a new one to replace it.' : 'Paste your key';
    $(saved).hidden = !has;
    $(remove).hidden = !has || fromServer;
  }
  $('tts-model').value = st.ttsModel;
  $('monthly-chars').value = st.monthlyCharacters;
  $('chars-left').textContent = `${st.charactersLeft.toLocaleString()} characters left this month.`;
  $('def-voice').replaceChildren(...S.voices.map((v) => el('option', { value: v, selected: v === st.voice }, cap(v))));
  $('def-mood').replaceChildren(...S.moods.map((m) => el('option', { value: m, selected: m === st.mood }, MOOD_NAMES[m] ?? m)));
  radios($('def-style'), 'defstyle', { ...S.styles, none: 'None' }, st.captionStyle);
  $('def-accent').value = st.accent;
  $('def-handle').value = st.handle;
}
$('openai-remove').addEventListener('click', async () => { try { await api.saveSettings({ openaiKey: null }); await refresh(); toast('Key removed.'); } catch (e) { toast(e.message); } });
$('pexels-remove').addEventListener('click', async () => { try { await api.saveSettings({ pexelsKey: null }); await refresh(); toast('Key removed.'); } catch (e) { toast(e.message); } });
$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { ttsModel: $('tts-model').value, monthlyCharacters: Number($('monthly-chars').value), voice: $('def-voice').value, mood: $('def-mood').value, captionStyle: document.querySelector('input[name=defstyle]:checked')?.value, accent: $('def-accent').value, handle: $('def-handle').value };
  if ($('openai-key').value.trim()) body.openaiKey = $('openai-key').value.trim();
  if ($('pexels-key').value.trim()) body.pexelsKey = $('pexels-key').value.trim();
  try { await api.saveSettings(body); showError('settings-error', ''); document.activeElement?.blur(); await refresh(); toast('Settings saved.'); } catch (err) { showError('settings-error', err.message); }
});

if (DEMO) $('demo-bar').hidden = false;
refresh();
