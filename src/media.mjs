import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FPS = 30;
const SOURCE_SECONDS = 12;
const STRATEGIES = ['copy', 'accurate', 'input-seek-make-zero'];

// Run ffmpeg without a shell, one thread, with bounded time and output.
function ffmpeg(args) {
  const bin = process.env.CUTPROOF_FFMPEG || 'ffmpeg';
  const r = spawnSync(bin, ['-hide_banner', '-nostdin', '-v', 'error', '-threads', '1', ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.error) throw new Error(`ffmpeg failed to run (${bin}): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ffmpeg exited ${r.status}: ${r.stderr.trim().slice(-400)}`);
  return r.stdout;
}

function validate(spec) {
  const fields = ['gop', 'start', 'duration', 'event'];
  if (!spec || !fields.every((k) => Number.isInteger(spec[k]))) {
    throw new Error('invalid spec: gop, start, duration and event must be integer seconds');
  }
  const { gop, start, duration, event } = spec;
  if (gop < 1 || start < 0 || duration < 1) throw new Error('invalid spec: need gop >= 1, start >= 0, duration >= 1');
  if (gop > SOURCE_SECONDS) throw new Error(`invalid spec: gop must be at most ${SOURCE_SECONDS} seconds`);
  if (start + duration > SOURCE_SECONDS) throw new Error(`invalid spec: range exceeds ${SOURCE_SECONDS}s source`);
  if (event < start || event >= start + duration) throw new Error('invalid spec: need start <= event < start + duration');
}

// MD5 of every decoded video frame, in presentation order.
function frameHashes(file) {
  const out = ffmpeg(['-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'framemd5', '-']);
  return out.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop().trim());
}

// Tiny synthetic testsrc2: 30 fps, 12 s, closed GOPs of `gop` seconds, no B-frames.
function makeSource(dir, gop) {
  const file = join(dir, `source-gop${gop}.mp4`);
  const g = String(gop * FPS);
  ffmpeg([
    '-y', '-f', 'lavfi', '-i', `testsrc2=size=128x72:rate=${FPS}:duration=${SOURCE_SECONDS}`,
    '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-bf', '0', '-g', g, '-keyint_min', g, '-sc_threshold', '0',
    file,
  ]);
  return file;
}

const EXPORTS = {
  copy: (src, s) => ['-i', src, '-ss', `${s.start}`, '-t', `${s.duration}`, '-c', 'copy'], // output seek
  'input-seek-make-zero': (src, s) => ['-ss', `${s.start}`, '-i', src, '-t', `${s.duration}`, '-c', 'copy', '-avoid_negative_ts', 'make_zero'],
  accurate: (src, s) => ['-ss', `${s.start}`, '-i', src, '-t', `${s.duration}`, '-c:v', 'libx264', '-threads', '1', '-qp', '0', '-pix_fmt', 'yuv420p', '-bf', '0'],
};

/** Export the range with `strategy` and compare decoded frames to the exact source range. */
export function verify(dir, spec, strategy) {
  validate(spec);
  if (!STRATEGIES.includes(strategy)) throw new Error(`unknown strategy "${strategy}"; use ${STRATEGIES.join(', ')}`);
  mkdirSync(dir, { recursive: true });

  const source = makeSource(dir, spec.gop);
  const all = frameHashes(source);
  if (all.length !== SOURCE_SECONDS * FPS) throw new Error(`source has ${all.length} frames, expected ${SOURCE_SECONDS * FPS}`);

  const out = join(dir, `${strategy}-${spec.start}-${spec.duration}.mp4`);
  ffmpeg(['-y', ...EXPORTS[strategy](source, spec), out]);
  const actual = frameHashes(out);
  if (actual.length === 0) throw new Error(`${strategy} export has no decodable frames`);

  const expected = all.slice(spec.start * FPS, (spec.start + spec.duration) * FPS);
  const eventHash = all[spec.event * FPS];
  return {
    strategy,
    expected,
    actual,
    eventKept: actual.includes(eventHash),
    exact: actual.length === expected.length && actual.every((h, i) => h === expected[i]),
    firstSourceFrame: all.indexOf(actual[0]),
    outputBytes: statSync(out).size,
  };
}

/** Make the source and the fast stream-copy candidate (the baseline) and report what survived. */
export function inspect(dir, spec) {
  return verify(dir, spec, 'copy');
}
