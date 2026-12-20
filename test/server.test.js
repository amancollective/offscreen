import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, fakeServices, makeSound, makePicture, makeClip, OPENAI_KEY, PEXELS_KEY, tmpDir } from './helpers.js';
import { staticFile } from '../server.mjs';
import { probe } from '../src/video.js';

const SCRIPT = 'Every night, a city tells you where people live.\nFollow the lights and you will find the roads.\nAnd above it all, the stars were there first.';

test('the app loads, only from this computer without a password, and a password protects it', async () => {
  let t = await start();
  try {
    const page = await fetch(`${t.base}/app/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /media-src 'self'/);
    const s = await t.json('/api/state');
    assert.equal(s.settings.ttsModel, 'gpt-4o-mini-tts');
    assert.equal(s.settings.hasOpenAI, false);
    assert.equal(s.settings.openaiKey, undefined);
    assert.equal((await fetch(`${t.base}/api/projects`, { method: 'POST', body: '{}' })).status, 403);
    assert.equal((await fetch(`${t.base}/api/state`, { headers: { 'X-Forwarded-For': '203.0.113.9' } })).status, 401);
  } finally { await t.close(); }
  t = await start({ OFFSCREEN_PASSWORD: 'open sesame' });
  try {
    assert.equal((await t.call('/api/state')).status, 401);
    assert.equal((await t.call('/api/login', { method: 'POST', body: { password: 'open sesame' } })).status, 200);
    assert.equal((await t.call('/api/state')).status, 200);
  } finally { await t.close(); }
});

test('projects: the script becomes scenes, and a new script keeps unchanged scenes', async () => {
  const t = await start();
  try {
    assert.equal((await t.call('/api/projects', { method: 'POST', body: { script: '  ' } })).status, 400);
    const { project: p } = await t.json('/api/projects', { method: 'POST', body: { title: 'Why cities glow', script: SCRIPT } });
    assert.equal(p.scenes.length, 3);
    assert.equal(p.scenes[0].query, 'night city people');
    assert.equal(p.format, 'landscape');
    const keep = p.scenes[1].id;
    const { project: q } = await t.json(`/api/projects/${p.id}/script`, { method: 'PUT', body: { script: `Lights at dusk.\n${SCRIPT.split('\n')[1]}` } });
    assert.equal(q.scenes.length, 2);
    assert.equal(q.scenes[1].id, keep);
    assert.equal((await t.call(`/api/projects/${p.id}`, { method: 'PUT', body: { voice: 'robot' } })).status, 400);
    const r = await t.json(`/api/projects/${p.id}`, { method: 'PUT', body: { voice: 'onyx', mood: 'deep', captionStyle: 'boxed', format: 'portrait', handle: '@cities' } });
    assert.equal(r.project.voice, 'onyx');
    // Nothing to export yet.
    const e = await t.call(`/api/projects/${p.id}/export`, { method: 'POST', body: { format: 'portrait' } });
    assert.match((await e.json()).error, /2 scenes have no voice-over yet/);
  } finally { await t.close(); }
});

test('voice-over with OpenAI, footage from Pexels, and the finished video in both formats', async () => {
  const svc = await fakeServices();
  const t = await start(svc.env);
  try {
    const { project: p } = await t.json('/api/projects', { method: 'POST', body: { title: 'Why cities glow', script: SCRIPT } });
    // Keys are needed, kept owner-only and never sent back.
    assert.match((await (await t.call(`/api/projects/${p.id}/voice`, { method: 'POST' })).json()).error, /OpenAI key/);
    assert.match((await (await t.call(`/api/projects/${p.id}/footage`, { method: 'POST' })).json()).error, /Pexels key/);
    await t.json('/api/settings', { method: 'PUT', body: { openaiKey: OPENAI_KEY, pexelsKey: PEXELS_KEY, monthlyCharacters: 200 } });
    assert.equal(fs.statSync(path.join(t.dataDir, 'config.json')).mode & 0o777, 0o600);
    const st = await t.json('/api/state');
    assert.ok(st.settings.hasOpenAI && st.settings.hasPexels);
    assert.ok(!JSON.stringify(st).includes(OPENAI_KEY) && !JSON.stringify(st).includes(PEXELS_KEY));

    // Voice-over
    assert.equal((await t.call(`/api/projects/${p.id}/voice`, { method: 'POST' })).status, 202);
    await t.settle();
    let s = await t.json('/api/state');
    let proj = s.projects[0];
    assert.equal(proj.job.status, 'done', proj.job.error);
    assert.ok(proj.scenes.every((x) => x.audio?.source === 'openai' && Math.abs(x.audio.duration - 1.5) < 0.1));
    assert.equal(s.settings.charactersLeft, 200 - SCRIPT.replace(/\n/g, '').length);
    const speech = svc.calls.filter((c) => c.path === '/openai/v1/audio/speech');
    assert.equal(speech.length, 3);
    assert.equal(speech[0].body.model, 'gpt-4o-mini-tts');
    assert.equal(speech[0].body.voice, 'alloy');
    assert.match(speech[0].body.instructions, /Calm documentary narrator/);
    assert.equal(speech[0].body.input, 'Every night, a city tells you where people live.');
    // A new voice makes the voice-over out of date; the limit stops a second run.
    await t.json(`/api/projects/${p.id}`, { method: 'PUT', body: { voice: 'nova' } });
    proj = (await t.json('/api/state')).projects[0];
    assert.ok(proj.scenes.every((x) => x.audio.stale));
    assert.match((await (await t.call(`/api/projects/${p.id}/voice`, { method: 'POST' })).json()).error, /characters and \d+ are left/);

    // Footage: one different clip a scene, searched in the project's shape.
    assert.equal((await t.call(`/api/projects/${p.id}/footage`, { method: 'POST' })).status, 202);
    await t.settle();
    proj = (await t.json('/api/state')).projects[0];
    assert.equal(proj.job.status, 'done', proj.job.error);
    assert.deepEqual(proj.scenes.map((x) => x.visual.credit.id), ['101', '102', '103']);
    const search = svc.calls.find((c) => c.path === '/pexels/videos/search');
    assert.equal(search.query.orientation, 'landscape');
    assert.equal(search.query.query, 'night city people');
    assert.ok(svc.calls.some((c) => c.path === '/files/101.mp4'));
    assert.ok(!svc.calls.some((c) => c.path === '/files/small.mp4'), 'the bigger file is chosen');
    assert.equal((await t.call(`/api/scenes/${proj.scenes[0].id}/thumb`)).headers.get('content-type'), 'image/jpeg');
    // Swapping one scene's clip.
    const { results } = await t.json(`/api/scenes/${proj.scenes[2].id}/search`, { method: 'POST', body: { query: 'starry sky' } });
    assert.equal(results.length, 3);
    assert.match(results[0].thumb, /\/img\/101\.jpg$/);
    const prev = await t.call(`/api/thumb?url=${encodeURIComponent(results[0].thumb)}`);
    assert.equal(prev.headers.get('content-type'), 'image/jpeg');
    assert.equal((await t.call(`/api/thumb?url=${encodeURIComponent('https://example.com/x.jpg')}`)).status, 400);
    const picked = await t.json(`/api/scenes/${proj.scenes[2].id}/pick`, { method: 'POST', body: { id: '101' } });
    assert.equal(picked.visual.credit.by, 'Maker 101');

    // Your own recording and picture for the second scene.
    const rec = makeSound(path.join(svc.dir, 'me.m4a'), 2);
    let r = await t.file(`/api/scenes/${proj.scenes[1].id}/audio`, rec);
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal((await r.json()).scene.audio.source, 'upload');
    r = await t.file(`/api/scenes/${proj.scenes[1].id}/visual`, makePicture(path.join(svc.dir, 'roads.png')));
    assert.equal((await r.json()).visual.kind, 'image');
    assert.equal((await t.file(`/api/scenes/${proj.scenes[1].id}/visual`, rec, 'notes.txt')).status, 400);
    // The first and third scenes still have the old voice: the export uses what's there.
    await t.json(`/api/projects/${p.id}`, { method: 'PUT', body: { handle: '@cities', captionStyle: 'boxed' } });
    r = await t.file(`/api/projects/${p.id}/music`, makeSound(path.join(svc.dir, 'music.mp3'), 4), 'Calm piano.mp3');
    assert.equal(r.status, 200);

    for (const [format, w, h] of [['landscape', 1920, 1080], ['portrait', 1080, 1920]]) {
      r = await t.call(`/api/projects/${p.id}/export`, { method: 'POST', body: { format } });
      assert.equal(r.status, 202);
      await t.settle();
      proj = (await t.json('/api/state')).projects[0];
      assert.equal(proj.exports[format].status, 'done', proj.exports[format].error ?? proj.job.error);
      const dl = await t.call(`/api/projects/${p.id}/video/${format}?download`);
      assert.match(dl.headers.get('content-disposition'), new RegExp(`why-cities-glow-${format === 'portrait' ? 'vertical' : '16x9'}\\.mp4`));
      const file = path.join(tmpDir(), 'v.mp4');
      fs.writeFileSync(file, Buffer.from(await dl.arrayBuffer()));
      const info = await probe(file);
      assert.deepEqual([info.width, info.height, info.audio], [w, h, true]);
      const expected = 1.5 + 2 + 1.5 + 3 * 0.4;
      assert.ok(Math.abs(info.duration - expected) < 0.3, `${format} duration ${info.duration}, expected about ${expected}`);
    }
    const srt = await (await t.call(`/api/projects/${p.id}/srt/landscape`)).text();
    assert.match(srt, /^1\n00:00:00,000 --> /);
    assert.match(srt, /Follow the/);
    const credits = await (await t.call(`/api/projects/${p.id}/credits`)).text();
    assert.match(credits, /Video by Maker 101 on Pexels: https:\/\/www\.pexels\.com\/video\/101\//);
    assert.doesNotMatch(credits, /Maker 102/); // the second scene now uses your own picture
    assert.match(credits, /AI-generated voice \(OpenAI text-to-speech\), with some scenes recorded by the creator/);
    // Changing a scene marks the exports out of date.
    await t.json(`/api/scenes/${proj.scenes[0].id}`, { method: 'PUT', body: { query: 'city at night' } });
    proj = (await t.json('/api/state')).projects[0];
    assert.equal(proj.exports.landscape.stale, true);
    assert.equal(fs.readdirSync(path.join(t.dataDir, 'tmp')).length, 0);
    // Removing the project removes its files.
    await t.json(`/api/projects/${p.id}`, { method: 'DELETE' });
    assert.ok(!fs.existsSync(path.join(t.dataDir, 'projects', p.id)));
  } finally { await t.close(); await svc.close(); }
});

test('the services\' errors reach the user', async () => {
  const svc = await fakeServices();
  const t = await start({ ...svc.env, OFFSCREEN_OPENAI_KEY: 'sk-wrong', OFFSCREEN_PEXELS_KEY: 'wrong' });
  try {
    const { project: p } = await t.json('/api/projects', { method: 'POST', body: { script: SCRIPT } });
    assert.equal((await t.json('/api/state')).settings.openaiFromServer, true);
    await t.call(`/api/projects/${p.id}/voice`, { method: 'POST' });
    await t.settle();
    const job = (await t.json('/api/state')).projects[0].job;
    assert.equal(job.status, 'failed');
    assert.match(job.error, /OpenAI turned down the key/);
    const r = await t.call(`/api/scenes/${p.scenes[0].id}/search`, { method: 'POST', body: { query: 'city' } });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /Pexels turned down the key/);
  } finally { await t.close(); await svc.close(); }
});

test('settings turn down bad input, and only the site folders are served', async () => {
  const t = await start();
  try {
    for (const body of [{ openaiKey: 'has spaces' }, { ttsModel: '' }, { voice: 'robot' }, { mood: 'angry' }, { captionStyle: 'wavy' }, { accent: 'pink' }, { monthlyCharacters: -5 }]) {
      assert.equal((await t.call('/api/settings', { method: 'PUT', body })).status, 400, JSON.stringify(body));
    }
  } finally { await t.close(); }
  assert.ok(staticFile('/app/'));
  assert.equal(staticFile('/../server.mjs'), null);
  assert.equal(staticFile('/app/%2e%2e/%2e%2e/server.mjs'), null);
  void makeClip;
});
