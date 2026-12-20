// Free stock footage from Pexels (https://www.pexels.com), searched with your
// own Pexels API key. Pexels asks apps to credit Pexels and the person who made
// each clip; Offscreen keeps both and puts them in each video's credits file.

export class PexelsError extends Error {}

/** Searches for videos. orientation is landscape or portrait. */
export async function searchVideos({ key, base = 'https://api.pexels.com', query, orientation = 'landscape', perPage = 8, fetch: doFetch = fetch }) {
  const q = String(query ?? '').trim().slice(0, 100);
  if (!q) throw new PexelsError('Give some words to search for.');
  const url = `${base}/videos/search?${new URLSearchParams({ query: q, orientation, per_page: String(perPage), size: 'medium' })}`;
  let res;
  try { res = await doFetch(url, { headers: { Authorization: key }, signal: AbortSignal.timeout(30e3) }); } catch (e) { throw new PexelsError(`Couldn't reach Pexels: ${e.message}`); }
  if (res.status === 401 || res.status === 403) throw new PexelsError('Pexels turned down the key. Check it in Settings.');
  if (res.status === 429) throw new PexelsError('Pexels says you\'ve made too many searches this hour. Try again later.');
  if (!res.ok) throw new PexelsError(`Pexels said: HTTP ${res.status}`);
  const j = await res.json();
  return (j.videos ?? []).map((v) => {
    const files = (v.video_files ?? []).filter((f) => f.file_type === 'video/mp4' && f.width && f.height && /^https?:/.test(f.link ?? ''));
    // The smallest file that is at least 1080 pixels on its short side, or else the biggest.
    const short = (f) => Math.min(f.width, f.height);
    const file = files.filter((f) => short(f) >= 1080).sort((a, b) => short(a) - short(b))[0] ?? files.sort((a, b) => short(b) - short(a))[0];
    if (!file) return null;
    return { id: String(v.id), duration: v.duration, thumb: v.image, pageUrl: v.url, by: v.user?.name ?? 'Unknown', byUrl: v.user?.url ?? '', file: { link: file.link, width: file.width, height: file.height } };
  }).filter(Boolean);
}

/** Downloads a file Pexels pointed to. Only https addresses (http only when base is set, for the tests). */
export async function download(url, { fetch: doFetch = fetch, allowHttp = false, maxBytes = 400 * 1048576 } = {}) {
  let u;
  try { u = new URL(url); } catch { throw new PexelsError('Pexels sent an address that isn\'t valid.'); }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw new PexelsError('Pexels sent an address that isn\'t https.');
  let res;
  try { res = await doFetch(u.href, { signal: AbortSignal.timeout(5 * 60e3) }); } catch (e) { throw new PexelsError(`Couldn't download the clip: ${e.message}`); }
  if (!res.ok) throw new PexelsError(`Couldn't download the clip: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > maxBytes) throw new PexelsError('That clip is too big.');
  return data;
}
