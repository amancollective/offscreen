import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitScript, searchWords } from '../src/script.js';
import { sceneLines, toAss } from '../src/captions.js';

test('a script becomes one scene a line, and long paragraphs split at sentences', () => {
  assert.deepEqual(splitScript('1. Every night, a city glows.\n\n- Follow the lights.\n  \nThe dark takes over.'), ['Every night, a city glows.', 'Follow the lights.', 'The dark takes over.']);
  const long = Array.from({ length: 12 }, (_, i) => `Sentence number ${i + 1} is here.`).join(' ');
  const parts = splitScript(long, { maxChars: 100 });
  assert.ok(parts.length > 3);
  assert.ok(parts.every((p) => p.length <= 100));
  assert.equal(parts.join(' '), long);
  assert.throws(() => splitScript('a\n'.repeat(81)), /up to 80/);
});

test('search words skip filler', () => {
  assert.equal(searchWords('Every night, a city tells you where people live.'), 'night city people');
  assert.equal(searchWords('And above it all, the stars were there first.'), 'above stars');
});

test('captions are spread over the voice-over and sized for each format', () => {
  const lines = sceneLines('Follow the lights and you will find the roads.', 3, 'bold', 10);
  assert.equal(lines[0].start, 10);
  assert.ok(lines.at(-1).end <= 13);
  const wide = toAss(lines, { width: 1920, height: 1080, handle: '@chan', until: 3.4 });
  assert.match(wide, /PlayResX: 1920/);
  assert.match(wide, /Style: Cap,Offscreen Captions,80,/);
  assert.match(wide, /Dialogue: 0,0:00:00.00,0:00:03.40,Handle/);
  assert.match(toAss(lines, {}), /Style: Cap,Offscreen Captions,96,/);
});
