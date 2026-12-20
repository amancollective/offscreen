// Video through ffmpeg: what a file is, a still frame, each scene with its
// footage, voice and captions, and the finished video.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FONTS_DIR = path.join(here, '..', 'assets', 'fonts');

export function run(bin, args, { input, timeoutMs = 6 * 3600e3 } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
    const out = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${bin} stopped: ${err.trim().split('\n').slice(-2).join(' ') || `code ${code}`}`));
    });
    p.stdin.on('error', () => {});
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

let ffmpegOk;
export async function hasFfmpeg() {
  if (ffmpegOk === undefined) ffmpegOk = await run('ffmpeg', ['-hide_banner', '-version']).then(() => true, () => false);
  return ffmpegOk;
}

/** Duration, size and whether there is sound. Throws if it isn't a video ffmpeg can read. */
export async function probe(file) {
  const out = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(out.toString('utf8'));
  const v = (j.streams ?? []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = (j.streams ?? []).find((s) => s.codec_type === 'audio');
  const duration = Number(j.format?.duration ?? v?.duration ?? 0);
  if (!a && !v) throw new Error('No video or sound in it.');
  let width = Number(v?.width ?? 0);
  let height = Number(v?.height ?? 0);
  const rot = Math.abs(Number(v?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0));
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  return { duration: Math.round(duration * 1000) / 1000, width, height, video: Boolean(v), audio: Boolean(a) };
}


/** A JPEG of one frame (or of a picture), 360 pixels wide. */
export async function still(file, at = 0.5) {
  return run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, at)), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '5', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1']);
}

/** Any sound file as a 48 kHz stereo MP3, the same for every scene. */
export async function toMp3(input, out) {
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-ac', '2', '-ar', '48000', '-b:a', '160k', '-f', 'mp3', out]);
  return out;
}

const escPath = (s) => s.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
export const SIZES = { landscape: [1920, 1080], portrait: [1080, 1920] };

/**
 * One scene: the footage (looped if it's shorter than the voice, or a picture
 * with a slow zoom), framed to fill the screen, with its voice and captions.
 * Every scene comes out with the same settings so they join without re-encoding.
 */
export async function renderScene({ visual, kind, audio, duration, format = 'landscape', assFile, out, fontsDir = FONTS_DIR }) {
  const [w, h] = SIZES[format];
  const frames = Math.ceil(duration * 30);
  const cover = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`;
  const subs = assFile ? `,subtitles=filename='${escPath(assFile)}':fontsdir='${escPath(fontsDir)}'` : '';
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  let vf;
  if (kind === 'image') {
    args.push('-i', visual);
    vf = `[0:v]${cover},zoompan=z='min(zoom+0.0007,1.15)':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=30,setsar=1${subs},format=yuv420p[v]`;
  } else {
    args.push('-stream_loop', '-1', '-i', visual);
    vf = `[0:v]fps=30,${cover},setsar=1${subs},format=yuv420p[v]`;
  }
  if (audio) args.push('-i', audio); else args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
  args.push('-filter_complex', `${vf};[1:a]aresample=48000,apad[a]`, '-map', '[v]', '-map', '[a]', '-t', duration.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-r', '30', '-g', '60', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', out);
  await run('ffmpeg', args);
  return out;
}

/** Joins the scenes into one video, with optional background music under the voice. */
export async function joinScenes({ scenes, out, music, musicVolume = 0.12, listFile }) {
  const fs = await import('node:fs');
  fs.writeFileSync(listFile, scenes.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  if (!music) {
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', out]);
    return out;
  }
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-stream_loop', '-1', '-i', music,
    '-filter_complex', `[1:a]volume=${Math.min(1, Math.max(0, musicVolume)).toFixed(2)},aresample=48000[m];[0:a][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`,
    '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out]);
  return out;
}
