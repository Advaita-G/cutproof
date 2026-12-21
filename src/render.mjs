import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CAPTION_BOX, CREDIT_BOX, LABEL_BOX, drawCaption, groupPhrases } from './captions.mjs';
import { probe } from './signals.mjs';

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
const SAMPLE_RATE = 48000;
const TARGET_LUFS = -14;
const TARGET_PEAK_DB = -1.5; // headroom under the -1 dB true-peak ceiling for AAC overshoot
const LIMITER = 0.841; // -1.5 dB, linear
const FRAME_EPSILON = 0.05; // a shot may overrun the container duration by this much
const STDERR_TAIL = 64_000;

const CROPS = ['center', 'left', 'right', 'fit'];
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const STORY_TYPES = ['comeback', 'challenge', 'tender', 'strange'];
const TONES = ['win', 'fail', 'question', 'aside'];
const LIMITS = { shots: 12, shotSeconds: 60, totalSeconds: 120, words: 240, labels: 24, wordChars: 80, labelChars: 40, creditChars: 80 };

export class PlanError extends Error {
  constructor(message) {
    super(`invalid plan: ${message}`);
    this.name = 'PlanError';
  }
}

const fail = (message) => {
  throw new PlanError(message);
};
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const round = (value) => Math.round(value * 1e6) / 1e6;

function exactKeys(value, allowed, where) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`${where} has unknown field "${key}"`);
  }
}

function checkText(value, where, max) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${where} must be a non-empty string`);
  if (CONTROL.test(value)) fail(`${where} contains control characters`);
  if (value.trim().length > max) fail(`${where} is longer than ${max} characters`);
  return value.trim();
}

function checkSource(source, where) {
  if (typeof source !== 'string' || source === '' || source.includes('\0')) fail(`${where} must be a non-empty path`);
  if (SCHEME.test(source)) fail(`${where} must be a local relative path, not a URL or drive path`);
  if (path.isAbsolute(source) || source.startsWith('\\')) fail(`${where} must be relative to the media root`);
  if (source.split(/[\\/]/).includes('..')) fail(`${where} escapes the media root`);
}

function checkShot(shot, index) {
  const where = `shots[${index}]`;
  if (!isObject(shot)) fail(`${where} must be an object`);
  exactKeys(shot, ['source', 'start', 'event', 'end', 'crop', 'zoom'], where);
  checkSource(shot.source, `${where}.source`);
  const { start, event, end } = shot;
  if (![start, event, end].every(isNumber)) fail(`${where} start, event and end must be numbers`);
  if (!(start >= 0 && start <= event && event < end)) fail(`${where} needs 0 <= start <= event < end`);
  if (end - start > LIMITS.shotSeconds) fail(`${where} is longer than ${LIMITS.shotSeconds} s`);
  const crop = shot.crop ?? 'center';
  if (!CROPS.includes(crop)) fail(`${where}.crop must be one of ${CROPS.join(', ')}`);
  const zoom = shot.zoom ?? 1;
  if (!isNumber(zoom) || zoom < 1 || zoom > 1.6) fail(`${where}.zoom must be a number from 1 to 1.6`);
  return { source: shot.source, start, event, end, crop, zoom };
}

/** Words and labels carry a shot index and source-time bounds inside that shot. */
function checkTimed(item, where, shots, maxChars, singleWord) {
  if (!isObject(item)) fail(`${where} must be an object`);
  exactKeys(item, ['shot', 'start', 'end', 'text'], where);
  if (!Number.isInteger(item.shot) || item.shot < 0 || item.shot >= shots.length) fail(`${where}.shot must index a shot`);
  if (!isNumber(item.start) || !isNumber(item.end) || item.end <= item.start) fail(`${where} needs numeric start < end`);
  const shot = shots[item.shot];
  if (item.start < shot.start - 0.001 || item.end > shot.end + 0.001) fail(`${where} lies outside shot ${item.shot}`);
  const text = checkText(item.text, `${where}.text`, maxChars);
  if (singleWord && /\s/.test(text)) fail(`${where}.text must be a single word`);
  return { shot: item.shot, start: item.start, end: item.end, text };
}

function checkList(list, name, max) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) fail(`${name} must be an array`);
  if (list.length > max) fail(`${name} has more than ${max} entries`);
  return list;
}

/**
 * Check the optional style and keep it with the plan. The renderer does not draw it yet:
 * emphasis colours, the flash and music have no effect on the video.
 */
function checkStyle(style, shots) {
  if (style === undefined || style === null) return null;
  if (!isObject(style)) fail('style must be an object');
  exactKeys(style, ['storyType', 'emphasis', 'flashAt', 'music'], 'style');
  if (!STORY_TYPES.includes(style.storyType)) fail(`style.storyType must be one of ${STORY_TYPES.join(', ')}`);
  const inShots = (index) => Number.isInteger(index) && index >= 0 && index < shots.length;
  const emphasis = checkList(style.emphasis, 'style.emphasis', LIMITS.words).map((item, i) => {
    const where = `style.emphasis[${i}]`;
    if (!isObject(item)) fail(`${where} must be an object`);
    exactKeys(item, ['shot', 'word', 'tone'], where);
    if (!inShots(item.shot)) fail(`${where}.shot must index a shot`);
    if (!TONES.includes(item.tone)) fail(`${where}.tone must be one of ${TONES.join(', ')}`);
    return { shot: item.shot, word: checkText(item.word, `${where}.word`, LIMITS.wordChars), tone: item.tone };
  });
  const flashAt = style.flashAt ?? null;
  if (flashAt !== null) {
    if (!isObject(flashAt)) fail('style.flashAt must be an object');
    exactKeys(flashAt, ['shot', 'time'], 'style.flashAt');
    if (!inShots(flashAt.shot)) fail('style.flashAt.shot must index a shot');
    const { start, end } = shots[flashAt.shot];
    if (!isNumber(flashAt.time) || flashAt.time < start || flashAt.time > end) fail('style.flashAt.time lies outside its shot');
  }
  const music = style.music ?? null;
  if (music !== null) {
    if (!isObject(music)) fail('style.music must be an object');
    exactKeys(music, ['file', 'creditLine'], 'style.music');
    checkSource(music.file, 'style.music.file');
    checkText(music.creditLine, 'style.music.creditLine', LIMITS.creditChars);
  }
  return { storyType: style.storyType, emphasis, flashAt, music };
}

/** Strictly validate a render plan and return a normalised copy. */
export function validatePlan(plan) {
  if (!isObject(plan)) fail('plan must be an object');
  exactKeys(plan, ['id', 'credit', 'shots', 'words', 'labels', 'endFreezeSeconds', 'style'], 'plan');
  if (typeof plan.id !== 'string' || !ID.test(plan.id)) fail('id must use letters, digits, ".", "_" or "-" (max 64)');
  const credit = checkText(plan.credit, 'credit', LIMITS.creditChars);

  if (!Array.isArray(plan.shots) || plan.shots.length === 0) fail('shots must be a non-empty array');
  if (plan.shots.length > LIMITS.shots) fail(`shots has more than ${LIMITS.shots} entries`);
  const shots = plan.shots.map(checkShot);

  const words = checkList(plan.words, 'words', LIMITS.words)
    .map((word, i) => checkTimed(word, `words[${i}]`, shots, LIMITS.wordChars, true));
  const labels = checkList(plan.labels, 'labels', LIMITS.labels)
    .map((label, i) => checkTimed(label, `labels[${i}]`, shots, LIMITS.labelChars, false));

  const endFreezeSeconds = plan.endFreezeSeconds ?? 0;
  if (!isNumber(endFreezeSeconds) || endFreezeSeconds < 0 || endFreezeSeconds > 1.5) {
    fail('endFreezeSeconds must be a number from 0 to 1.5');
  }
  const total = shots.reduce((sum, shot) => sum + shot.end - shot.start, 0) + endFreezeSeconds;
  if (total > LIMITS.totalSeconds) fail(`the highlight is longer than ${LIMITS.totalSeconds} s`);
  const style = checkStyle(plan.style, shots);
  return { id: plan.id, credit, shots, words, labels, endFreezeSeconds, ...(style ? { style } : {}) };
}

/** Whole-frame schedule: every shot lasts a whole number of frames, so audio and video stay in step. */
function schedule(plan) {
  let frame = 0;
  const shots = plan.shots.map((shot) => {
    const frames = Math.max(1, Math.round((shot.end - shot.start) * FPS));
    const placed = { ...shot, frames, startFrame: frame, endFrame: frame + frames };
    frame += frames;
    return placed;
  });
  const freezeFrames = Math.round(plan.endFreezeSeconds * FPS);
  return { shots, freezeFrames, duration: (frame + freezeFrames) / FPS };
}

function buildTimeline({ shots, freezeFrames, duration }) {
  const timeline = shots.map((shot, index) => ({
    kind: 'shot',
    shot: index,
    source: shot.source,
    sourceStart: shot.start,
    sourceEnd: round(shot.start + shot.frames / FPS),
    event: shot.event,
    outputStart: round(shot.startFrame / FPS),
    outputEnd: round(shot.endFrame / FPS),
    eventOutput: round(Math.min(shot.endFrame, shot.startFrame + (shot.event - shot.start) * FPS) / FPS),
  }));
  if (freezeFrames > 0) {
    const last = timeline[timeline.length - 1];
    timeline.push({
      kind: 'freeze',
      shot: last.shot,
      source: last.source,
      sourceStart: last.sourceEnd,
      sourceEnd: last.sourceEnd,
      outputStart: last.outputEnd,
      outputEnd: round(duration),
    });
  }
  return timeline;
}

/** Run a program without a shell; resolves with the tail of stderr. */
function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], shell: false });
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(error.code === 'ENOENT' ? `${command} not found on PATH` : `${command} could not start: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${command} timed out after ${timeoutMs} ms`));
      if (code !== 0) return reject(new Error(`${command} exited with ${code ?? signal}: ${stderr.trim().slice(-1500) || 'no error output'}`));
      return resolve(stderr);
    });
  });
}

async function resolveSource(root, source) {
  const real = await realpath(path.resolve(root, source)).catch(() => null);
  if (!real) throw new PlanError(`source not found: "${source}"`);
  const relative = path.relative(root, real);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new PlanError(`source "${source}" resolves outside the media root`);
  }
  return real;
}

const seconds = (value) => value.toFixed(6);

/**
 * One shot's video chain. Crops scale the frame to cover 1080x1920 with one
 * factor for both axes (never a stretch) and cut the window; "fit" floats the
 * whole frame over a blurred copy that fills the screen.
 */
function videoChain(shot, i) {
  const head = `[${i}:v:0]setpts=PTS-STARTPTS,fps=${FPS}`;
  const tail = `setsar=1,tpad=stop_mode=clone:stop_duration=0.2,trim=end_frame=${shot.frames},setpts=PTS-STARTPTS,format=yuv420p[v${i}]`;
  if (shot.crop === 'fit') {
    return [
      `${head},split=2[bg${i}][fg${i}]`,
      // Blur a quarter-size copy: same look, a sixteenth of the work.
      `[bg${i}]scale=${WIDTH / 4}:${HEIGHT / 4}:force_original_aspect_ratio=increase,crop=${WIDTH / 4}:${HEIGHT / 4},gblur=sigma=8,eq=brightness=-0.12,scale=${WIDTH}:${HEIGHT}[blur${i}]`,
      `[fg${i}]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease[sharp${i}]`,
      `[blur${i}][sharp${i}]overlay=(W-w)/2:(H-h)/2,${tail}`,
    ].join(';');
  }
  const factor = `max(${WIDTH}/iw,${HEIGHT}/ih)*${shot.zoom}`;
  const x = { center: `(in_w-${WIDTH})/2`, left: '0', right: `in_w-${WIDTH}` }[shot.crop];
  return `${head},scale=w='ceil(iw*${factor})':h='ceil(ih*${factor})',crop=w=${WIDTH}:h=${HEIGHT}:x='${x}':y='(in_h-${HEIGHT})/2',${tail}`;
}

function audioChain(shot, index, hasAudio) {
  const length = seconds(shot.frames / FPS);
  if (!hasAudio) return `anullsrc=r=${SAMPLE_RATE}:cl=stereo:d=${length},aformat=sample_fmts=fltp[a${index}]`;
  return `[${index}:a:0]aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,atrim=end=${length},apad=whole_dur=${length}[a${index}]`;
}

const loudnormBase = `loudnorm=I=${TARGET_LUFS}:TP=${TARGET_PEAK_DB}:LRA=11`;

function shotInputs(shots) {
  return shots.flatMap((shot) => [
    '-ss', seconds(shot.start), '-t', seconds(shot.frames / FPS), '-threads', '2',
    '-protocol_whitelist', 'file', '-i', `file:${shot.file}`,
  ]);
}

/** Pass one: measure the concatenated audio so pass two can apply a clean linear gain. */
async function measureLoudness(shots, timeoutMs) {
  const chains = shots.map((shot, i) => audioChain(shot, i, shot.hasAudio));
  const joined = shots.map((_, i) => `[a${i}]`).join('');
  const graph = `${chains.join(';')};${joined}concat=n=${shots.length}:v=0:a=1,${loudnormBase}:print_format=json[measured]`;
  const stderr = await run('ffmpeg', [
    '-nostdin', '-hide_banner', '-nostats', '-loglevel', 'info', ...shotInputs(shots),
    '-filter_complex', graph, '-map', '[measured]', '-f', 'null', '-',
  ], timeoutMs);

  const open = stderr.lastIndexOf('{');
  const close = stderr.lastIndexOf('}');
  if (open < 0 || close < open) throw new Error('loudnorm did not report a measurement');
  const report = JSON.parse(stderr.slice(open, close + 1));
  const values = ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'].map((key) => Number(report[key]));
  // Silent audio measures as -inf: leave it silent instead of amplifying noise.
  return values.every(Number.isFinite) ? { i: values[0], tp: values[1], lra: values[2], thresh: values[3], offset: values[4] } : null;
}

/** Draw credit, caption and label PNGs; returns overlays in output time. */
async function drawOverlays(plan, sched, dir) {
  const overlays = [];
  const toOutput = (shotIndex, time) => {
    const shot = sched.shots[shotIndex];
    return Math.min(shot.endFrame, shot.startFrame + Math.max(0, time - shot.start) * FPS) / FPS;
  };
  const add = async (drawn, start, end) => {
    if (end !== undefined && end - start < 0.5 / FPS) return;
    const file = path.join(dir, `overlay-${String(overlays.length).padStart(4, '0')}.png`);
    await writeFile(file, drawn.png);
    overlays.push({ file, x: drawn.x, y: drawn.y, start, end });
  };

  const credit = ['Credit:', ...plan.credit.split(/\s+/)];
  await add(drawCaption(credit, { box: CREDIT_BOX, maxSize: 30, upper: false }));

  for (const phrase of groupPhrases(plan.words)) {
    const parts = phrase.words.map((word) => word.text);
    for (const [i, word] of phrase.words.entries()) {
      const until = i + 1 < parts.length ? phrase.words[i + 1].start : word.end;
      await add(drawCaption(parts, { active: i }), toOutput(phrase.shot, word.start), toOutput(phrase.shot, until));
    }
  }
  for (const label of plan.labels) {
    const drawn = drawCaption(label.text.split(/\s+/), { box: LABEL_BOX, maxSize: 96 });
    await add(drawn, toOutput(label.shot, label.start), toOutput(label.shot, label.end));
  }
  return overlays;
}

function renderGraph(sched, shots, overlays, loudness) {
  const video = shots.map(videoChain);
  const audio = shots.map((shot, i) => audioChain(shot, i, shot.hasAudio));
  const pairs = shots.map((_, i) => `[v${i}][a${i}]`).join('');
  const parts = [...video, ...audio, `${pairs}concat=n=${shots.length}:v=1:a=1[vc][ac]`];

  let current = 'vc';
  if (sched.freezeFrames > 0) {
    parts.push(`[vc]tpad=stop_mode=clone:stop_duration=${seconds(sched.freezeFrames / FPS)}[vt]`);
    current = 'vt';
  }
  overlays.forEach((overlay, k) => {
    const enable = overlay.end === undefined ? '' : `:enable='gte(t,${seconds(overlay.start)})*lt(t,${seconds(overlay.end)})'`;
    parts.push(`[${current}][${shots.length + k}:v]overlay=${overlay.x}:${overlay.y}${enable}[o${k}]`);
    current = `o${k}`;
  });
  parts.push(`[${current}]format=yuv420p[vout]`);

  const normalise = loudness
    ? `${loudnormBase}:measured_I=${loudness.i}:measured_TP=${loudness.tp}:measured_LRA=${loudness.lra}:measured_thresh=${loudness.thresh}:offset=${loudness.offset}:linear=true,`
      + `aresample=${SAMPLE_RATE},alimiter=limit=${LIMITER}:level=0,aformat=sample_fmts=fltp:channel_layouts=stereo,`
    : '';
  parts.push(`[ac]${normalise}apad=whole_dur=${seconds(sched.duration)}[aout]`);
  return parts.join(';');
}

/**
 * Render an edit plan to a 1080x1920 H.264/AAC short with burned-in captions.
 * Returns {outputPath, planPath, reviewStatus, duration, timeline}; both paths
 * are relative to workDir and live in a fresh folder made for this call.
 */
export async function renderHighlight(plan, { mediaRoot = '.local/media', workDir = '.local/work' } = {}) {
  const checked = validatePlan(plan);
  const root = await realpath(path.resolve(mediaRoot)).catch(() => fail(`media root not found: ${mediaRoot}`));

  const probed = new Map();
  const sched = schedule(checked);
  for (const shot of sched.shots) {
    shot.file = await resolveSource(root, shot.source);
    if (!probed.has(shot.file)) probed.set(shot.file, await probe(shot.file));
    const info = probed.get(shot.file);
    if (!info.hasVideo) fail(`${shot.source} has no video stream`);
    if (shot.end > info.duration + FRAME_EPSILON) fail(`shot ends at ${shot.end} s but ${shot.source} lasts ${info.duration} s`);
    shot.hasAudio = info.hasAudio;
  }

  const base = path.resolve(workDir);
  await mkdir(base, { recursive: true });
  const outDir = await mkdtemp(path.join(base, `${checked.id}-`));
  const scratch = path.join(outDir, '.scratch');
  const partial = path.join(outDir, '.highlight.mp4.part');
  const partialPlan = path.join(outDir, '.plan.json.part');
  const finalVideo = path.join(outDir, 'highlight.mp4');
  const finalPlan = path.join(outDir, 'plan.json');

  try {
    await mkdir(scratch);
    const timeoutMs = 60_000 + sched.duration * 20_000;
    const overlays = await drawOverlays(checked, sched, scratch);
    const loudness = sched.shots.some((shot) => shot.hasAudio) ? await measureLoudness(sched.shots, timeoutMs) : null;

    await run('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      ...shotInputs(sched.shots),
      ...overlays.flatMap((overlay) => ['-i', overlay.file]),
      '-filter_complex', renderGraph(sched, sched.shots, overlays, loudness),
      '-map', '[vout]', '-map', '[aout]',
      '-threads', '2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS),
      '-c:a', 'aac', '-b:a', '160k', '-ar', String(SAMPLE_RATE), '-ac', '2',
      '-t', seconds(sched.duration), '-movflags', '+faststart', '-f', 'mp4', partial,
    ], timeoutMs);
    await rename(partial, finalVideo);

    const outputPath = path.relative(base, finalVideo);
    const planPath = path.relative(base, finalPlan);
    const timeline = buildTimeline(sched);
    const record = { plan: checked, outputPath, reviewStatus: 'pending', duration: round(sched.duration), loudness, timeline };
    await writeFile(partialPlan, `${JSON.stringify(record, null, 2)}\n`);
    await rename(partialPlan, finalPlan);
    await rm(scratch, { recursive: true, force: true });
    return { outputPath, planPath, reviewStatus: 'pending', duration: round(sched.duration), timeline };
  } catch (error) {
    await rm(outDir, { recursive: true, force: true });
    throw error;
  }
}
