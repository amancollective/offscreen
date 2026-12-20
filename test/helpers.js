import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.mjs';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'offscreen-test-'));
export const NOW = Date.parse('2027-03-10T12:00:00Z');
export const OPENAI_KEY = 'sk-test-0123456789';
export const PEXELS_KEY = 'pexels-test-key';
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1e8 });

export function makeClip(file, { seconds = 2, width = 1280, height = 720 } = {}) { ff(['-f', 'lavfi', '-i', `testsrc=size=${width}x${height}:rate=25:duration=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]); return file; }
export function makeSound(file, seconds = 1.5) { ff(['-f', 'lavfi', '-i', `sine=frequency=300:duration=${seconds}`, file]); return file; }
export function makePicture(file) { ff(['-f', 'lavfi', '-i', 'testsrc=size=800x600', '-frames:v', '1', file]); return file; }

/** Pretend OpenAI text-to-speech and Pexels, on one server. */
export async function fakeServices() {
  const dir = tmpDir();
  const speech = fs.readFileSync(makeSound(path.join(dir, 'speech.mp3'), 1.5));
  const clips = ['101', '102', '103'].map((id) => ({ id, data: fs.readFileSync(makeClip(path.join(dir, `${id}.mp4`), { seconds: 1 })) }));
  const thumb = fs.readFileSync(makePicture(path.join(dir, 'thumb.jpg')));
  const calls = [];
  let base = '';
  const state = { results: 3 };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = new URL(req.url, 'http://x');
    const call = { path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization };
    calls.push(call);
    const out = (status, o) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/openai/v1/audio/speech') {
      if (req.headers.authorization !== `Bearer ${OPENAI_KEY}`) return out(401, { error: { message: 'Incorrect API key provided.' } });
      call.body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      return res.end(speech);
    }
    if (url.pathname === '/pexels/videos/search') {
      if (req.headers.authorization !== PEXELS_KEY) return out(401, { error: 'Unauthorized' });
      return out(200, { videos: clips.slice(0, state.results).map((c) => ({ id: Number(c.id), duration: 1, url: `https://www.pexels.com/video/${c.id}/`, image: `${base}/img/${c.id}.jpg`, user: { name: `Maker ${c.id}`, url: `https://www.pexels.com/@maker${c.id}` }, video_files: [{ file_type: 'video/mp4', width: 640, height: 360, link: `${base}/files/small.mp4` }, { file_type: 'video/mp4', width: 1280, height: 720, link: `${base}/files/${c.id}.mp4` }] })) });
    }
    let m;
    if ((m = /^\/files\/(\d+)\.mp4$/.exec(url.pathname))) { res.writeHead(200, { 'Content-Type': 'video/mp4' }); return res.end(clips.find((c) => c.id === m[1]).data); }
    if (url.pathname.startsWith('/img/')) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(thumb); }
    out(404, { error: 'Not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return { calls, state, dir, env: { OFFSCREEN_OPENAI_BASE: `${base}/openai`, OFFSCREEN_PEXELS_BASE: `${base}/pexels` }, base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

export async function start(env = {}, { dataDir = tmpDir(), clock = { t: NOW } } = {}) {
  const server = createServer({ env, dataDir, log: () => {}, now: () => clock.t });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', body, raw, headers = {} } = {}) => {
    const h = { ...(method !== 'GET' ? { 'X-Offscreen': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers };
    const r = await fetch(base + p, { method, headers: h, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return r;
  };
  const json = async (p, o) => (await call(p, o)).json();
  const settle = async () => { for (let i = 0; i < 6000 && !server.idle(); i++) await new Promise((r) => setTimeout(r, 10)); };
  const file = (p, f, name) => call(p, { method: 'POST', raw: fs.readFileSync(f), headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(name ?? path.basename(f)) } });
  return { server, base, call, json, settle, file, dataDir, clock, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
