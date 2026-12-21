import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { spokenSpan } from './plan.mjs';
import { probe } from './signals.mjs';

// Gives the reviewer something to look at: one image of frames from the finished clip, and measured facts.

const FRAMES_ACROSS = 12;
const FRAMES_AT_END = 6;
const END_SECONDS = 3;
const COLUMNS = 6;
const FRAME_W = 270;
const FRAME_H = 480;
const NUMBER = String.raw`(-?[\d.]+(?:e-?\d+)?)`;

const exec = promisify(execFile);
const round = (n) => Math.round(n * 100) / 100;

async function ffmpeg(args, what) {
  try {
    const { stderr } = await exec('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', ...args], { timeout: 300_000, killSignal: 'SIGKILL', maxBuffer: 32_000_000 });
    return stderr;
  } catch (error) {
    throw new Error(`${what} failed: ${(error.stderr || error.message).trim().slice(-500)}`);
  }
}

/** 12 times spread across the clip, then 6 across its last three seconds. */
export function frameTimes(duration) {
  const evenly = (from, length, count) => Array.from({ length: count }, (_, i) => round(from + ((i + 0.5) * length) / count));
  const tail = Math.min(END_SECONDS, duration);
  return [...evenly(0, duration, FRAMES_ACROSS), ...evenly(duration - tail, tail, FRAMES_AT_END)];
}

/** Read loudness, silent spans and black spans out of the ffmpeg log. */
export function parseFacts(log, duration) {
  const loudness = new RegExp(String.raw`Integrated loudness:\s+I:\s+${NUMBER} LUFS`).exec(log);
  const silentSpans = [];
  for (const [, edge, value] of log.matchAll(new RegExp(`silence_(start|end): ${NUMBER}`, 'g'))) {
    if (edge === 'start') silentSpans.push({ start: round(Math.max(0, Number(value))), end: round(duration) }); // open until its end is logged
    else if (silentSpans.length > 0) silentSpans.at(-1).end = round(Number(value));
  }
  const blackSpans = Array.from(
    log.matchAll(new RegExp(String.raw`black_start:${NUMBER}\s+black_end:${NUMBER}`, 'g')),
    ([, start, end]) => ({ start: round(Number(start)), end: round(Number(end)) }),
  );
  return { duration: round(duration), loudnessLufs: loudness ? Number(loudness[1]) : null, silentSpans, blackSpans };
}

async function makeSheet(file, times, sheet) {
  const inputs = times.flatMap((time) => ['-ss', String(time), '-t', '0.2', '-threads', '1', '-protocol_whitelist', 'file', '-i', `file:${file}`]);
  const frames = times.map((_, i) => `[${i}:v]trim=end_frame=1,setpts=PTS-STARTPTS,scale=${FRAME_W}:${FRAME_H},setsar=1[f${i}]`);
  const layout = times.map((_, i) => `${(i % COLUMNS) * FRAME_W}_${Math.floor(i / COLUMNS) * FRAME_H}`).join('|');
  const graph = `${frames.join(';')};${times.map((_, i) => `[f${i}]`).join('')}xstack=inputs=${times.length}:layout=${layout},format=yuvj420p[sheet]`;
  await ffmpeg(['-loglevel', 'error', '-y', ...inputs, '-filter_complex', graph, '-map', '[sheet]', '-frames:v', '1', '-update', '1', '-q:v', '3', `file:${sheet}`], 'contact sheet');
}

/** Look at a finished clip. Returns the contact sheet path, saved beside the clip, and the measured facts. */
export async function inspectClip(file, renderPlan) {
  const { duration } = await probe(file);
  const sheet = path.join(path.dirname(file), 'contact-sheet.jpg');
  const times = frameTimes(duration);
  await makeSheet(file, times, sheet);
  const log = await ffmpeg([
    '-loglevel', 'info', '-protocol_whitelist', 'file', '-i', `file:${file}`,
    '-filter_complex', '[0:v]blackdetect=d=0.1:pix_th=0.1[v];[0:a]silencedetect=noise=-45dB:d=0.5,ebur128=framelog=verbose[a]',
    '-map', '[v]', '-map', '[a]', '-f', 'null', '-',
  ], 'clip measurement');
  return {
    sheet,
    facts: { ...parseFacts(log, duration), ...spokenSpan(renderPlan), contactSheet: { columns: COLUMNS, frameTimes: times } },
  };
}
