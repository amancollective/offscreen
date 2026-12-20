// Runs Offscreen.
//   /app/   the app: script, voice-over, footage and export
// Settings:
//   PORT, HOST                 where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   OFFSCREEN_PASSWORD         the password (needed when not on your own computer)
//   OFFSCREEN_OPENAI_KEY       your OpenAI key, for the voice-over (or enter it in Settings)
//   OFFSCREEN_PEXELS_KEY       your Pexels key, for footage (or enter it in Settings)
//   OFFSCREEN_DATA_DIR         where everything is kept (default ./data)
//   OFFSCREEN_TRUST_PROXY      set to 1 behind a proxy such as Render's
//   OFFSCREEN_SECRET           signs sign-in cookies (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, InputError, FORMATS } from './src/store.js';
import { sceneLines, toAss, toSrt, STYLES } from './src/captions.js';
import { hasFfmpeg, probe, still, toMp3, renderScene, joinScenes, SIZES } from './src/video.js';
import { speak, VOICES, MOODS, OpenAIError } from './src/openai.js';
import { searchVideos, download, PexelsError } from './src/pexels.js';
import { searchWords } from './src/script.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
const VIDEO_EXT = ['.mp4', '.mov', '.webm', '.m4v', '.mkv'];
const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'video';
const ID = '([a-f0-9]{12})';
const TAIL = 0.4; // seconds of quiet after each scene's voice

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'demo', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: doFetch = fetch } = {}) {
  const dir = dataDir ?? env.OFFSCREEN_DATA_DIR ?? path.join(here, 'data');
  const store = new Store(dir, { now });
  const password = env.OFFSCREEN_PASSWORD || '';
  const trustProxy = env.OFFSCREEN_TRUST_PROXY === '1';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const openaiKey = () => env.OFFSCREEN_OPENAI_KEY || store.config.openaiKey || '';
  const pexelsKey = () => env.OFFSCREEN_PEXELS_KEY || store.config.pexelsKey || '';
  const openaiBase = env.OFFSCREEN_OPENAI_BASE || undefined;
  const pexelsBase = env.OFFSCREEN_PEXELS_BASE || undefined;
  const testHost = pexelsBase ? new URL(pexelsBase).host : null;

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'owner' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req, max = 2e6) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError(`That file is over ${Math.round(max / 1048576)} MB.`); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function readJson(req) {
    const b = await readBody(req, 500000);
    try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }
  function sendMedia(req, res, file, type, extra = {}) {
    const size = fs.statSync(file).size;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', ...extra };
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : size - Number(m[2]);
      let end = m[1] && m[2] ? Number(m[2]) : size - 1;
      start = Math.max(0, start); end = Math.min(size - 1, end);
      if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...head, 'Content-Length': size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  // ----- the work queue: one job at a time -----
  const queue = [];
  let busy = false;
  const pump = async () => {
    if (busy) return;
    const job = queue.shift();
    if (!job) return;
    busy = true;
    try { await job(); } catch (e) { log(e); }
    busy = false;
    pump();
  };
  const failMessage = (e) => (e instanceof OpenAIError || e instanceof PexelsError || e instanceof InputError ? e.message : `Something went wrong: ${e.message}`);
  function projectJob(p, kind, work, extra = {}) {
    p.job = { kind, status: 'queued', at: store.iso(), ...extra };
    store.save();
    queue.push(async () => {
      p.job.status = 'working';
      store.save();
      try { Object.assign(p.job, (await work()) ?? {}); p.job.status = 'done'; } catch (e) { p.job = { kind, ...extra, status: 'failed', error: failMessage(e) }; if (!(e instanceof OpenAIError || e instanceof PexelsError || e instanceof InputError)) log(e); }
      store.save();
    });
    pump();
  }
  const busyCheck = (p) => { if (p.job?.status === 'queued' || p.job?.status === 'working') throw new InputError('Offscreen is already working on this project. Wait until it has finished.'); };

  // ----- voice-over -----
  const needsVoice = (s) => !s.audio || (s.audio.source === 'openai' && s.audio.stale);
  async function voiceOver(p) {
    let done = 0;
    for (const s of p.scenes) {
      if (!needsVoice(s)) continue;
      const mp3 = await speak({ key: openaiKey(), base: openaiBase, model: store.config.ttsModel, voice: p.voice, instructions: MOODS[p.mood], text: s.text, fetch: doFetch });
      const tmp = path.join(dir, 'tmp', `${s.id}.raw.mp3`);
      fs.writeFileSync(tmp, mp3);
      try { await toMp3(tmp, store.audioFile(p, s)); } finally { fs.rmSync(tmp, { force: true }); }
      s.audio = { source: 'openai', duration: (await probe(store.audioFile(p, s))).duration, voice: p.voice, mood: p.mood };
      done++;
      store.save();
    }
    store.staleExports(p);
    return { done };
  }

  // ----- footage -----
  async function saveVisual(p, s, data, ext, credit) {
    store.dropVisual(p, s);
    s.visual = { source: credit ? 'pexels' : 'upload', kind: IMAGE_EXT.includes(ext) ? 'image' : 'video', ext, credit: credit ?? null };
    const file = store.visualFile(p, s);
    fs.writeFileSync(file, data);
    try {
      const info = await probe(file);
      if (!info.video) throw new Error('no picture');
      Object.assign(s.visual, { width: info.width, height: info.height, duration: s.visual.kind === 'image' ? null : info.duration });
      fs.writeFileSync(store.thumbFile(p, s), await still(file, s.visual.kind === 'image' ? 0 : Math.min(1, info.duration / 2)));
    } catch {
      store.dropVisual(p, s);
      throw new InputError('Offscreen couldn\'t read that file. Use a video (MP4, MOV or WebM) or a picture (JPEG, PNG or WebP).');
    }
    store.staleExports(p);
    store.save();
    return s.visual;
  }
  const orientation = (p) => (p.format === 'portrait' ? 'portrait' : 'landscape');
  async function search(p, s, query) {
    s.results = await searchVideos({ key: pexelsKey(), base: pexelsBase, query, orientation: orientation(p), fetch: doFetch });
    s.searched = query;
    store.save();
    return s.results;
  }
  async function pick(p, s, r) {
    const data = await download(r.file.link, { fetch: doFetch, allowHttp: Boolean(pexelsBase) });
    return saveVisual(p, s, data, '.mp4', { id: r.id, by: r.by, byUrl: r.byUrl, pageUrl: r.pageUrl });
  }
  async function autoFootage(p) {
    let found = 0;
    const missing = [];
    for (const s of p.scenes) {
      if (s.visual) continue;
      const query = s.query || searchWords(s.text) || p.title;
      const results = await search(p, s, query);
      const used = new Set(p.scenes.map((x) => x.visual?.credit?.id).filter(Boolean));
      const r = results.find((x) => !used.has(x.id)) ?? results[0];
      if (!r) { missing.push(s.id); continue; }
      await pick(p, s, r);
      found++;
    }
    return { found, missing: missing.length };
  }

  // ----- export -----
  async function exportVideo(p, format) {
    const work = path.join(dir, 'tmp', `${p.id}-${format}`);
    fs.mkdirSync(work, { recursive: true });
    const [w, h] = SIZES[format];
    try {
      const files = [];
      const srt = [];
      let t = 0;
      for (const [i, s] of p.scenes.entries()) {
        const duration = s.audio.duration + TAIL;
        let ass = null;
        const lines = sceneLines(s.text, s.audio.duration, p.captionStyle === 'none' ? 'minimal' : p.captionStyle);
        srt.push(...lines.map((l) => ({ ...l, start: l.start + t, end: l.end + t })));
        if (p.captionStyle !== 'none' || p.handle) {
          ass = path.join(work, `${i}.ass`);
          fs.writeFileSync(ass, toAss(p.captionStyle === 'none' ? [] : lines, { style: p.captionStyle, accent: p.accent, handle: p.handle, width: w, height: h, until: duration }));
        }
        const out = path.join(work, `${String(i).padStart(3, '0')}.mp4`);
        await renderScene({ visual: store.visualFile(p, s), kind: s.visual.kind, audio: store.audioFile(p, s), duration, format, assFile: ass, out });
        files.push(out);
        t += duration;
        p.job.progress = `${i + 1} of ${p.scenes.length} scenes`;
        store.save();
      }
      const out = path.join(work, 'video.mp4');
      await joinScenes({ scenes: files, out, music: p.music ? store.musicFile(p) : null, musicVolume: p.musicVolume, listFile: path.join(work, 'list.txt') });
      fs.renameSync(out, store.exportFile(p, format));
      fs.writeFileSync(store.exportFile(p, format).replace(/\.mp4$/, '.srt'), toSrt(srt));
      p.exports[format] = { status: 'done', at: store.iso(), duration: Math.round(t * 10) / 10, size: fs.statSync(store.exportFile(p, format)).size };
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }
  function credits(p) {
    const lines = [`Credits for "${p.title}"`, ''];
    const seen = new Set();
    for (const s of p.scenes) {
      const c = s.visual?.credit;
      if (!c || seen.has(c.id)) continue;
      seen.add(c.id);
      lines.push(`Video by ${c.by} on Pexels: ${c.pageUrl}`);
    }
    if (!seen.size) lines.push('No footage from Pexels in this video.');
    lines.push('', `Voice-over: ${p.scenes.some((s) => s.audio?.source === 'openai') ? 'AI-generated voice (OpenAI text-to-speech)' : 'recorded by the creator'}${p.scenes.some((s) => s.audio?.source === 'upload') && p.scenes.some((s) => s.audio?.source === 'openai') ? ', with some scenes recorded by the creator' : ''}.`);
    lines.push('Made with Offscreen.');
    return lines.join('\r\n') + '\r\n';
  }

  const state = async () => ({
    projects: store.projects,
    settings: { ...store.config, openaiKey: undefined, pexelsKey: undefined, hasOpenAI: Boolean(openaiKey()), hasPexels: Boolean(pexelsKey()), openaiFromServer: Boolean(env.OFFSCREEN_OPENAI_KEY), pexelsFromServer: Boolean(env.OFFSCREEN_PEXELS_KEY), charactersLeft: store.charactersLeft() },
    voices: VOICES, moods: Object.keys(MOODS), styles: Object.fromEntries(Object.entries(STYLES).map(([k, v]) => [k, v.name])), formats: FORMATS,
    ffmpeg: await hasFfmpeg(),
    setup: { passwordSet: Boolean(password) },
  });

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-offscreen'] !== '1') return send(res, 403, { error: 'Sign in from the app.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set OFFSCREEN_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && method !== 'HEAD' && req.headers['x-offscreen'] !== '1') return send(res, 403, { error: 'Changes must come from the app.' });

    if (route === '/api/state' && method === 'GET') return send(res, 200, await state());
    if (route === '/api/settings' && method === 'PUT') { store.setSettings(await readJson(req)); return send(res, 200, { ok: true }); }
    if (route === '/api/thumb' && method === 'GET') {
      // Pexels previews, passed through so the page loads nothing from other sites.
      let u;
      try { u = new URL(url.searchParams.get('url') ?? ''); } catch { return send(res, 400, { error: 'Not a picture address.' }); }
      const ok = (u.protocol === 'https:' && (u.hostname === 'images.pexels.com' || u.hostname.endsWith('.pexels.com'))) || (testHost && u.host === testHost);
      if (!ok) return send(res, 400, { error: 'Only Pexels previews.' });
      let r;
      try { r = await doFetch(u.href, { signal: AbortSignal.timeout(15e3) }); } catch { return send(res, 502, { error: 'Couldn\'t load the preview.' }); }
      const type = r.headers.get('content-type') ?? '';
      if (!r.ok || !/^image\/(jpeg|png|webp)/.test(type)) return send(res, 502, { error: 'Couldn\'t load the preview.' });
      const data = Buffer.from(await r.arrayBuffer());
      if (data.length > 5e6) return send(res, 502, { error: 'That preview is too big.' });
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.end(data);
    }
    if (route === '/api/projects' && method === 'POST') return send(res, 201, { project: store.addProject(await readJson(req)) });

    if ((m = new RegExp(`^/api/projects/${ID}(?:/(script|voice|footage|music|export|credits|video|srt))?(?:/(landscape|portrait))?$`).exec(route))) {
      const p = store.project(m[1]);
      if (!p) return send(res, 404, { error: 'That project isn\'t here.' });
      const what = m[2];
      const format = m[3];
      if (!what && method === 'PUT') { busyCheck(p); store.setProject(p, await readJson(req)); return send(res, 200, { project: p }); }
      if (!what && method === 'DELETE') { store.removeProject(p.id); return send(res, 200, { ok: true }); }
      if (what === 'script' && method === 'PUT') { busyCheck(p); store.setScript(p, String((await readJson(req)).script ?? '')); return send(res, 200, { project: p }); }
      if (what === 'voice' && method === 'POST') {
        busyCheck(p);
        if (!openaiKey()) throw new InputError('Add your OpenAI key in Settings first, or record your own voice for each scene.');
        const chars = p.scenes.filter(needsVoice).reduce((n, s) => n + s.text.length, 0);
        if (!chars) throw new InputError('Every scene already has its voice-over.');
        store.spendCharacters(chars);
        projectJob(p, 'voice', () => voiceOver(p));
        return send(res, 202, { job: p.job });
      }
      if (what === 'footage' && method === 'POST') {
        busyCheck(p);
        if (!pexelsKey()) throw new InputError('Add your Pexels key in Settings first, or upload your own footage for each scene.');
        if (p.scenes.every((s) => s.visual)) throw new InputError('Every scene already has footage. Swap scenes one at a time.');
        projectJob(p, 'footage', () => autoFootage(p));
        return send(res, 202, { job: p.job });
      }
      if (what === 'music' && method === 'POST') {
        busyCheck(p);
        const raw = await readBody(req, 50 * 1048576);
        const tmp = path.join(dir, 'tmp', `${p.id}.music`);
        fs.writeFileSync(tmp, raw);
        try {
          const info = await probe(tmp).catch(() => null);
          if (!info?.audio) throw new InputError('Use a music file such as MP3, M4A or WAV.');
          if (p.music) fs.rmSync(store.musicFile(p), { force: true });
          p.music = { ext: '.mp3', name: decodeURIComponent(String(req.headers['x-filename'] ?? 'Music')).slice(0, 100), duration: info.duration };
          await toMp3(tmp, store.musicFile(p));
        } finally { fs.rmSync(tmp, { force: true }); }
        store.staleExports(p);
        store.save();
        return send(res, 200, { music: p.music });
      }
      if (what === 'music' && method === 'DELETE') { busyCheck(p); if (p.music) fs.rmSync(store.musicFile(p), { force: true }); p.music = null; store.staleExports(p); store.save(); return send(res, 200, { ok: true }); }
      if (what === 'export' && method === 'POST') {
        busyCheck(p);
        const f = (await readJson(req)).format;
        if (!FORMATS[f]) throw new InputError('Choose 16:9 or vertical.');
        const noVoice = p.scenes.filter((s) => !s.audio).length;
        const noFootage = p.scenes.filter((s) => !s.visual).length;
        if (noVoice) throw new InputError(`${noVoice} scene${noVoice === 1 ? ' has' : 's have'} no voice-over yet.`);
        if (noFootage) throw new InputError(`${noFootage} scene${noFootage === 1 ? ' has' : 's have'} no footage yet.`);
        if (!(await hasFfmpeg())) throw new InputError('Offscreen needs ffmpeg on the server to make videos. Install it, or use the Docker image.');
        p.exports[f] = { status: 'working' };
        projectJob(p, 'export', async () => { try { await exportVideo(p, f); } catch (e) { p.exports[f] = { status: 'failed', error: failMessage(e) }; throw e; } }, { format: f });
        return send(res, 202, { job: p.job });
      }
      if (what === 'video' && format && (method === 'GET' || method === 'HEAD')) {
        if (p.exports[format]?.status !== 'done') return send(res, 404, { error: 'Export this video first.' });
        return sendMedia(req, res, store.exportFile(p, format), 'video/mp4', url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="${slug(p.title)}-${format === 'portrait' ? 'vertical' : '16x9'}.mp4"` } : {});
      }
      if (what === 'srt' && format && method === 'GET') {
        if (p.exports[format]?.status !== 'done') return send(res, 404, { error: 'Export this video first.' });
        res.writeHead(200, { 'Content-Type': 'application/x-subrip; charset=utf-8', 'Content-Disposition': `attachment; filename="${slug(p.title)}-${format === 'portrait' ? 'vertical' : '16x9'}.srt"` });
        return res.end(fs.readFileSync(store.exportFile(p, format).replace(/\.mp4$/, '.srt')));
      }
      if (what === 'credits' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${slug(p.title)}-credits.txt"`, 'Cache-Control': 'no-store' });
        return res.end(credits(p));
      }
    }

    if ((m = new RegExp(`^/api/scenes/${ID}(?:/(audio|visual|thumb|search|pick))?$`).exec(route))) {
      const f = store.findScene(m[1]);
      if (!f) return send(res, 404, { error: 'That scene isn\'t here.' });
      const { project: p, scene: s } = f;
      const what = m[2];
      if (method !== 'GET') busyCheck(p);
      if (!what && method === 'PUT') { store.setScene(p, s, await readJson(req)); return send(res, 200, { scene: s }); }
      if (what === 'audio' && method === 'GET') { if (!s.audio) return send(res, 404, { error: 'No voice-over yet.' }); return sendMedia(req, res, store.audioFile(p, s), 'audio/mpeg'); }
      if (what === 'audio' && method === 'DELETE') { store.dropAudio(p, s); store.staleExports(p); store.save(); return send(res, 200, { ok: true }); }
      if (what === 'audio' && method === 'POST') {
        const tmp = path.join(dir, 'tmp', `${s.id}.upload`);
        fs.writeFileSync(tmp, await readBody(req, 50 * 1048576));
        try {
          const info = await probe(tmp).catch(() => null);
          if (!info?.audio || !(info.duration > 0.2)) throw new InputError('Use a recording such as MP3, M4A or WAV.');
          await toMp3(tmp, store.audioFile(p, s));
          s.audio = { source: 'upload', duration: (await probe(store.audioFile(p, s))).duration };
        } finally { fs.rmSync(tmp, { force: true }); }
        store.staleExports(p);
        store.save();
        return send(res, 200, { scene: s });
      }
      if (what === 'thumb' && method === 'GET') {
        if (!s.visual) return send(res, 404, { error: 'No footage yet.' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-cache' });
        return res.end(fs.readFileSync(store.thumbFile(p, s)));
      }
      if (what === 'visual' && method === 'POST') {
        const ext = path.extname(decodeURIComponent(String(req.headers['x-filename'] ?? ''))).toLowerCase();
        if (![...IMAGE_EXT, ...VIDEO_EXT].includes(ext)) throw new InputError('Use a video (MP4, MOV or WebM) or a picture (JPEG, PNG or WebP).');
        const visual = await saveVisual(p, s, await readBody(req, 500 * 1048576), ext === '.jpeg' ? '.jpg' : ext, null);
        return send(res, 200, { visual });
      }
      if (what === 'visual' && method === 'DELETE') { store.dropVisual(p, s); store.staleExports(p); store.save(); return send(res, 200, { ok: true }); }
      if (what === 'search' && method === 'POST') {
        if (!pexelsKey()) throw new InputError('Add your Pexels key in Settings first.');
        const q = String((await readJson(req)).query ?? s.query).trim().slice(0, 100);
        if (q) s.query = q;
        return send(res, 200, { results: await search(p, s, q) });
      }
      if (what === 'pick' && method === 'POST') {
        const b = await readJson(req);
        const r = s.results.find((x) => x.id === String(b.id));
        if (!r) throw new InputError('Search again, then choose a clip.');
        return send(res, 200, { visual: await pick(p, s, r) });
      }
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError || e instanceof PexelsError || e instanceof OpenAIError ? 400 : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  Object.assign(server, { store, password, idle: () => !busy && queue.length === 0 });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.requestTimeout = 0;
  server.listen(port, process.env.HOST || '127.0.0.1', async () => {
    console.log(`Offscreen is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No OFFSCREEN_PASSWORD set, so it only works from this computer.');
    if (!(await hasFfmpeg())) console.log('  ffmpeg isn\'t installed. Offscreen needs it to make videos: install ffmpeg, or use the Docker image.');
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}
