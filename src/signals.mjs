import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

const SAMPLE_RATE = 8000;
const FRAME_RATE = 5;
const FRAME_W = 32;
const FRAME_H = 18;
const FRAME_BYTES = FRAME_W * FRAME_H;
const SILENCE_FLOOR_DB = -100;
const FFMPEG_BASE = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '1', '-protocol_whitelist', 'file'];

const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;

/** Run a program without a shell, feeding stdout chunks to onData. */
function run(command, args, { timeoutMs, onData }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let stderr = '';
    let timedOut = false;
    let failure = null;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.stdout.on('data', (chunk) => {
      try {
        onData(chunk);
      } catch (error) {
        failure = error;
        child.kill('SIGKILL');
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(error.code === 'ENOENT' ? `${command} not found on PATH` : `${command} could not start: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (timedOut) return reject(new Error(`${command} timed out after ${timeoutMs} ms`));
      if (code !== 0) return reject(new Error(`${command} exited with ${code ?? signal}: ${stderr.trim() || 'no error output'}`));
      resolve();
    });
  });
}

/** Only plain local files are accepted: no URLs, no protocols. */
async function localInput(file) {
  if (typeof file !== 'string' || file === '' || file.includes('\0')) {
    throw new TypeError('file must be a non-empty path');
  }
  if (/^[a-z][a-z0-9+.-]+:/i.test(file)) throw new Error(`only local files are accepted, got "${file}"`);
  const absolute = path.resolve(file);
  const info = await stat(absolute).catch(() => null);
  if (!info?.isFile()) throw new Error(`not a readable file: ${file}`);
  return absolute;
}

/** Return {duration, hasAudio, hasVideo} for a local media file. */
export async function probe(file, { timeoutMs = 30_000 } = {}) {
  const input = await localInput(file);
  let output = '';
  await run(
    'ffprobe',
    ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', `file:${input}`],
    { timeoutMs, onData: (chunk) => (output += chunk) },
  );
  let info;
  try {
    info = JSON.parse(output);
  } catch {
    throw new Error(`ffprobe returned unreadable output for ${file}`);
  }
  const duration = Number(info.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(`${file} has no valid duration`);
  const types = (info.streams ?? []).map((stream) => stream.codec_type);
  return { duration, hasAudio: types.includes('audio'), hasVideo: types.includes('video') };
}

/** Stream decoded mono PCM and return RMS dB per window (null where there is no data). */
async function loudness(input, count, windowSeconds, timeoutMs) {
  const sumSquares = new Float64Array(count);
  const samples = new Float64Array(count);
  const perWindow = SAMPLE_RATE * windowSeconds;
  let carry = Buffer.alloc(0);
  let index = 0;

  await run('ffmpeg', [...FFMPEG_BASE, '-i', input, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'], {
    timeoutMs,
    onData(chunk) {
      const buffer = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const usable = buffer.length - (buffer.length % 2);
      for (let offset = 0; offset < usable; offset += 2, index += 1) {
        const window = Math.floor(index / perWindow);
        if (window >= count) continue;
        const value = buffer.readInt16LE(offset);
        sumSquares[window] += value * value;
        samples[window] += 1;
      }
      carry = Buffer.from(buffer.subarray(usable));
    },
  });

  return Array.from(sumSquares, (sum, i) => {
    if (samples[i] === 0) return null;
    const db = 20 * Math.log10(Math.sqrt(sum / samples[i]) / 32768);
    return round(Math.max(db, SILENCE_FLOOR_DB), 2);
  });
}

/** Stream small grayscale frames and return mean absolute frame difference (0..1) per window. */
async function motion(input, count, windowSeconds, timeoutMs) {
  const sums = new Float64Array(count);
  const diffs = new Float64Array(count);
  let pending = Buffer.alloc(0);
  let previous = null;
  let frame = 0;
  const filter = `fps=${FRAME_RATE},scale=${FRAME_W}:${FRAME_H}:flags=area,format=gray`;

  await run('ffmpeg', [...FFMPEG_BASE, '-i', input, '-map', '0:v:0', '-an', '-vf', filter, '-f', 'rawvideo', 'pipe:1'], {
    timeoutMs,
    onData(chunk) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let offset = 0;
      for (; offset + FRAME_BYTES <= pending.length; offset += FRAME_BYTES, frame += 1) {
        const current = pending.subarray(offset, offset + FRAME_BYTES);
        const window = Math.floor(frame / FRAME_RATE / windowSeconds);
        if (previous && window < count) {
          let total = 0;
          for (let i = 0; i < FRAME_BYTES; i += 1) total += Math.abs(current[i] - previous[i]);
          sums[window] += total / FRAME_BYTES / 255;
          diffs[window] += 1;
        }
        previous = Buffer.from(current);
      }
      pending = Buffer.from(pending.subarray(offset));
    },
  });

  return Array.from(sums, (sum, i) => (diffs[i] === 0 ? null : round(sum / diffs[i], 4)));
}

/**
 * Measure loudness and motion per window without holding the media in memory.
 * Returns {duration, windows:[{start, end, rmsDb, motion}]}; a missing audio
 * or video stream yields null for that signal, never an invented value.
 */
export async function readSignals(file, { windowSeconds = 1, timeoutMs } = {}) {
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) throw new RangeError('windowSeconds must be a positive number');
  const input = `file:${await localInput(file)}`;
  const { duration, hasAudio, hasVideo } = await probe(file);
  const limit = timeoutMs ?? Math.max(60_000, duration * 1000);
  const count = Math.max(1, Math.ceil(duration / windowSeconds - 1e-9));

  const rms = hasAudio ? await loudness(input, count, windowSeconds, limit) : null;
  const move = hasVideo ? await motion(input, count, windowSeconds, limit) : null;

  const windows = Array.from({ length: count }, (_, i) => ({
    start: round(i * windowSeconds, 6),
    end: round(Math.min(duration, (i + 1) * windowSeconds), 6),
    rmsDb: rms ? rms[i] : null,
    motion: move ? move[i] : null,
  }));
  return { duration, windows };
}
