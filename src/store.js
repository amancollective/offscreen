// Offscreen's data, kept in the data folder:
//   config.json           your API keys and settings (readable by its owner only)
//   offscreen.json        projects, their scenes and this month's usage
//   projects/<id>/        each project's voice-over, footage, music and finished videos
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STYLES } from './captions.js';
import { VOICES, MOODS } from './openai.js';
import { splitScript, searchWords } from './script.js';

export class InputError extends Error {}
const id = () => crypto.randomBytes(6).toString('hex');
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function writeJson(file, data, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

export const DEFAULTS = { openaiKey: '', pexelsKey: '', ttsModel: 'gpt-4o-mini-tts', monthlyCharacters: 200000, voice: 'alloy', mood: 'calm', captionStyle: 'bold', accent: '#FF7EB6', handle: '' };
export const FORMATS = { landscape: '16:9', portrait: 'Vertical' };

export class Store {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
    this.configFile = path.join(dir, 'config.json');
    this.dataFile = path.join(dir, 'offscreen.json');
    this.config = { ...DEFAULTS, ...readJson(this.configFile, {}) };
    const d = readJson(this.dataFile, {});
    this.projects = d.projects ?? [];
    this.usage = d.usage ?? { month: '', characters: 0 };
    for (const p of this.projects) {
      if (p.job && (p.job.status === 'queued' || p.job.status === 'working')) p.job = { kind: p.job.kind, status: 'failed', error: 'Offscreen restarted before this finished. Try again.' };
    }
  }
  iso() { return new Date(this.now()).toISOString(); }
  saveConfig() { writeJson(this.configFile, this.config, 0o600); }
  save() { writeJson(this.dataFile, { projects: this.projects, usage: this.usage }); }

  // ----- usage -----
  charactersLeft() {
    const m = this.iso().slice(0, 7);
    if (this.usage.month !== m) this.usage = { month: m, characters: 0 };
    return Math.max(0, this.config.monthlyCharacters - this.usage.characters);
  }
  spendCharacters(n) {
    if (n > this.charactersLeft()) throw new InputError(`This voice-over needs ${n.toLocaleString('en')} characters and ${this.charactersLeft().toLocaleString('en')} are left this month. Raise the limit in Settings, or record your own voice.`);
    this.usage.characters += n;
    this.save();
  }

  setSettings(input = {}) {
    const c = this.config;
    for (const k of ['openaiKey', 'pexelsKey']) {
      if (input[k] === null) c[k] = '';
      else if (typeof input[k] === 'string' && input[k].trim()) {
        const v = input[k].trim();
        if (/\s/.test(v) || v.length > 300) throw new InputError('That doesn\'t look like an API key.');
        c[k] = v;
      }
    }
    if (input.ttsModel !== undefined) { const v = text(input.ttsModel, 60); if (!/^[\w.:-]+$/.test(v)) throw new InputError('Give a voice model, like gpt-4o-mini-tts.'); c.ttsModel = v; }
    if (input.monthlyCharacters !== undefined) { const n = Number(input.monthlyCharacters); if (!(Number.isInteger(n) && n >= 0 && n <= 1e8)) throw new InputError('The limit is a whole number.'); c.monthlyCharacters = n; }
    this.setLook(c, input);
    this.saveConfig();
  }
  /** Voice, mood, caption style, colour and handle, for the defaults or one project. */
  setLook(target, input) {
    if (input.voice !== undefined) { if (!VOICES.includes(input.voice)) throw new InputError('Choose one of the voices.'); target.voice = input.voice; }
    if (input.mood !== undefined) { if (!(input.mood in MOODS)) throw new InputError('Choose one of the voice styles.'); target.mood = input.mood; }
    if (input.captionStyle !== undefined) { if (!(input.captionStyle in STYLES) && input.captionStyle !== 'none') throw new InputError('Choose a caption style.'); target.captionStyle = input.captionStyle; }
    if (input.accent !== undefined) { if (!/^#[0-9a-f]{6}$/i.test(input.accent)) throw new InputError('The colour should look like #FF7EB6.'); target.accent = input.accent.toUpperCase(); }
    if (input.handle !== undefined) target.handle = text(input.handle, 40);
  }

  // ----- projects -----
  project(pid) { return this.projects.find((p) => p.id === pid) ?? null; }
  folder(p, sub = '') { const d = path.join(this.dir, 'projects', p.id, sub); fs.mkdirSync(d, { recursive: true }); return d; }
  audioFile(p, s) { return path.join(this.folder(p, 'audio'), `${s.id}.mp3`); }
  visualFile(p, s) { return path.join(this.folder(p, 'visual'), `${s.id}${s.visual?.ext ?? ''}`); }
  thumbFile(p, s) { return path.join(this.folder(p, 'visual'), `${s.id}.thumb.jpg`); }
  musicFile(p) { return path.join(this.folder(p), `music${p.music?.ext ?? ''}`); }
  exportFile(p, format) { return path.join(this.folder(p, 'out'), `${format}.mp4`); }
  newScene(t) { return { id: id(), text: t, query: searchWords(t), audio: null, visual: null, results: [] }; }
  scenesFrom(script) {
    try { return splitScript(script); } catch (e) { throw new InputError(e.message); }
  }
  addProject({ title, script, format }) {
    const lines = this.scenesFrom(script);
    if (!lines.length) throw new InputError('Paste a script first: one scene a line.');
    const c = this.config;
    const p = { id: id(), title: text(title, 100) || text(lines[0], 60), format: FORMATS[format] ? format : 'landscape', voice: c.voice, mood: c.mood, captionStyle: c.captionStyle, accent: c.accent, handle: c.handle, musicVolume: 0.12, music: null, createdAt: this.iso(), job: null, exports: {}, scenes: lines.map((l) => this.newScene(l)) };
    this.projects.unshift(p);
    this.save();
    return p;
  }
  /** A new script keeps the voice and footage of scenes whose words haven't changed. */
  setScript(p, script) {
    const lines = this.scenesFrom(script);
    if (!lines.length) throw new InputError('The script is empty.');
    const old = [...p.scenes];
    const scenes = lines.map((l) => {
      const i = old.findIndex((s) => s.text === l);
      return i >= 0 ? old.splice(i, 1)[0] : this.newScene(l);
    });
    for (const s of old) this.dropScene(p, s);
    p.scenes = scenes;
    this.staleExports(p);
    this.save();
  }
  setProject(p, input) {
    if (input.title !== undefined) p.title = text(input.title, 100) || p.title;
    if (input.format !== undefined) { if (!FORMATS[input.format]) throw new InputError('Choose 16:9 or vertical.'); p.format = input.format; }
    if (input.musicVolume !== undefined) { const v = Number(input.musicVolume); if (!(v >= 0 && v <= 1)) throw new InputError('Music volume is between 0 and 1.'); p.musicVolume = v; }
    const before = `${p.voice}|${p.mood}`;
    this.setLook(p, input);
    // A new voice makes the AI voice-over out of date.
    if (`${p.voice}|${p.mood}` !== before) for (const s of p.scenes) if (s.audio?.source === 'openai') s.audio.stale = true;
    this.staleExports(p);
    this.save();
  }
  staleExports(p) { for (const e of Object.values(p.exports)) if (e.status === 'done') e.stale = true; }
  removeProject(pid) {
    const p = this.project(pid);
    if (!p) return false;
    if (p.job?.status === 'working') throw new InputError('Wait until Offscreen has finished working on this project.');
    fs.rmSync(path.join(this.dir, 'projects', p.id), { recursive: true, force: true });
    this.projects = this.projects.filter((x) => x !== p);
    this.save();
    return true;
  }

  // ----- scenes -----
  findScene(sid) { for (const p of this.projects) { const s = p.scenes.find((x) => x.id === sid); if (s) return { project: p, scene: s }; } return null; }
  dropAudio(p, s) { fs.rmSync(this.audioFile(p, s), { force: true }); s.audio = null; }
  dropVisual(p, s) { if (s.visual) { fs.rmSync(this.visualFile(p, s), { force: true }); fs.rmSync(this.thumbFile(p, s), { force: true }); } s.visual = null; }
  dropScene(p, s) { this.dropAudio(p, s); this.dropVisual(p, s); }
  setScene(p, s, input) {
    if (input.text !== undefined) {
      const t = text(input.text, 600);
      if (!t) throw new InputError('A scene needs some words. To remove it, take it out of the script.');
      if (t !== s.text) { s.text = t; if (s.audio?.source === 'openai') this.dropAudio(p, s); else if (s.audio) s.audio.stale = true; }
    }
    if (input.query !== undefined) s.query = text(input.query, 100);
    this.staleExports(p);
    this.save();
  }
}
