// Turns a script into scenes: one scene for each line or short paragraph, with
// a few search words for finding footage.

const STOP = new Set('a an and are as at be been but by can could did do does for from had has have he her here him his how i if in into is it its just let like me more most my no not now of on one only or our out over she so some than that the their them then there these they this those to too up us very was we were what when where which while who why will with would you your yours about after again every tells tell take takes find finds first live lives know see look get got make made way thing things really all also am any because before being below between both down during each few further into itself more off once other own same should such through under until upon whom'.split(' '));

/** Splits a script into scenes. Blank lines and line breaks start new scenes; very long paragraphs are split at sentences. */
export function splitScript(text, { maxChars = 260, maxScenes = 80 } = {}) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const scenes = [];
  for (const line of lines) {
    if (line.length <= maxChars) { scenes.push(line); continue; }
    let cur = '';
    for (const sentence of line.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [line]) {
      if (cur && (cur + sentence).length > maxChars) { scenes.push(cur.trim()); cur = ''; }
      cur += sentence;
    }
    if (cur.trim()) scenes.push(cur.trim());
  }
  if (scenes.length > maxScenes) throw new Error(`That script makes ${scenes.length} scenes. Offscreen takes up to ${maxScenes}: split it into two videos.`);
  return scenes;
}

/** A few words to search for footage: the longest words that aren't filler, in the order they appear. */
export function searchWords(text, count = 3) {
  const words = String(text).toLowerCase().replace(/[’']s\b/g, '').match(/[a-z][a-z-]+/g) ?? [];
  const picked = [...new Set(words.filter((w) => w.length > 2 && !STOP.has(w)))];
  const best = [...picked].sort((a, b) => b.length - a.length).slice(0, count);
  return picked.filter((w) => best.includes(w)).join(' ');
}
