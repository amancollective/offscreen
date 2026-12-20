// The voice-over, made with your OpenAI key through OpenAI's text-to-speech.

export class OpenAIError extends Error {}

export const VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'];
export const MOODS = {
  calm: 'Calm documentary narrator. Measured pace, warm and clear, with natural pauses.',
  upbeat: 'Upbeat explainer. Friendly and energetic, a little quicker than usual.',
  deep: 'Deep, serious documentary voice. Slow and deliberate.',
  plain: '',
};

/** Speaks one scene's text. Returns MP3 data. instructions only work with models that take them, such as gpt-4o-mini-tts. */
export async function speak({ key, base = 'https://api.openai.com', model = 'gpt-4o-mini-tts', voice = 'alloy', instructions = '', text, fetch: doFetch = fetch }) {
  const body = { model, voice, input: String(text).slice(0, 4000), response_format: 'mp3' };
  if (instructions && !/^tts-1/.test(model)) body.instructions = instructions;
  let res;
  try {
    res = await doFetch(`${base}/v1/audio/speech`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(180e3) });
  } catch (e) { throw new OpenAIError(`Couldn't reach OpenAI: ${e.message}`); }
  if (!res.ok) {
    const text2 = await res.text().catch(() => '');
    let msg = text2.slice(0, 300);
    try { msg = JSON.parse(text2).error?.message ?? msg; } catch { /* not JSON */ }
    if (res.status === 401) throw new OpenAIError(`OpenAI turned down the key: ${msg}`);
    if (res.status === 429) throw new OpenAIError(`OpenAI says you've hit a rate or spending limit: ${msg}`);
    throw new OpenAIError(`OpenAI said: ${msg || `HTTP ${res.status}`}`);
  }
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length < 100) throw new OpenAIError('OpenAI sent back no sound.');
  return data;
}
