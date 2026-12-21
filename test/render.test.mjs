import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { PlanError, renderHighlight, validatePlan } from '../src/render.mjs';

const ffmpeg = (args) => {
  const run = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], { encoding: 'utf8' });
  assert.equal(run.status, 0, `ffmpeg failed: ${run.stderr || run.error}`);
};

const validPlan = () => ({
  id: 'demo-1',
  credit: 'Creator A',
  shots: [
    { source: 'take.mp4', start: 0, event: 0.5, end: 1, crop: 'center', zoom: 1.2 },
    { source: 'take.mp4', start: 1.5, event: 2, end: 2.5, crop: 'fit', zoom: 1 },
  ],
  words: [
    { shot: 0, start: 0.1, end: 0.5, text: 'Wait' },
    { shot: 0, start: 0.5, end: 0.9, text: 'what' },
    { shot: 1, start: 1.6, end: 2, text: 'Nope' },
  ],
  labels: [{ shot: 1, start: 2.1, end: 2.4, text: '*STARES*' }],
  endFreezeSeconds: 0.3,
});

describe('plan validation', () => {
  it('accepts a complete plan and fills in crop and zoom defaults', () => {
    const plan = validatePlan(validPlan());
    assert.equal(plan.shots.length, 2);
    assert.equal(plan.endFreezeSeconds, 0.3);

    const minimal = validatePlan({ id: 'x', credit: 'Me', shots: [{ source: 'a.mp4', start: 1, event: 1, end: 2 }] });
    assert.deepEqual(minimal.shots[0], { source: 'a.mp4', start: 1, event: 1, end: 2, crop: 'center', zoom: 1 });
    assert.deepEqual([minimal.words, minimal.labels, minimal.endFreezeSeconds], [[], [], 0]);
  });

  const invalid = {
    'a non-object plan': () => null,
    'an array plan': () => [],
    'an unknown plan field': (p) => ({ ...p, music: 'x.mp3' }),
    'a missing id': (p) => ({ ...p, id: undefined }),
    'an id with a slash': (p) => ({ ...p, id: '../evil' }),
    'an empty credit': (p) => ({ ...p, credit: '  ' }),
    'a credit with control characters': (p) => ({ ...p, credit: 'A\nB' }),
    'no shots': (p) => ({ ...p, shots: [] }),
    'shots that are not an array': (p) => ({ ...p, shots: {} }),
    'too many shots': (p) => ({ ...p, shots: Array.from({ length: 13 }, () => p.shots[0]) }),
    'an absolute source': (p) => (p.shots[0].source = '/etc/passwd', p),
    'a source that escapes': (p) => (p.shots[0].source = '../secret.mp4', p),
    'a URL source': (p) => (p.shots[0].source = 'http://example.com/a.mp4', p),
    'a start after the event': (p) => (p.shots[0].start = 0.6, p),
    'an event at the end': (p) => (p.shots[0].event = 1, p),
    'a negative start': (p) => (p.shots[0].start = -1, p),
    'a non-finite end': (p) => (p.shots[0].end = Infinity, p),
    'a string time': (p) => (p.shots[0].start = '0', p),
    'an unknown crop': (p) => (p.shots[0].crop = 'stretch', p),
    'a zoom below 1': (p) => (p.shots[0].zoom = 0.9, p),
    'a zoom above 1.6': (p) => (p.shots[0].zoom = 1.7, p),
    'an unknown shot field': (p) => (p.shots[0].volume = 2, p),
    'a negative freeze': (p) => ({ ...p, endFreezeSeconds: -0.1 }),
    'a freeze above 1.5': (p) => ({ ...p, endFreezeSeconds: 1.6 }),
    'a freeze that is not a number': (p) => ({ ...p, endFreezeSeconds: '1' }),
    'words that are not an array': (p) => ({ ...p, words: 'hello' }),
    'a word with no shot': (p) => (delete p.words[0].shot, p),
    'a word for a missing shot': (p) => (p.words[0].shot = 2, p),
    'a word before its shot': (p) => (p.words[0].start = -0.5, p),
    'a word after its shot': (p) => (p.words[0].end = 1.5, p),
    'a word that ends before it starts': (p) => (p.words[0].end = 0.05, p),
    'a word with empty text': (p) => (p.words[0].text = '', p),
    'a word with two words': (p) => (p.words[0].text = 'two words', p),
    'a word that is too long': (p) => (p.words[0].text = 'x'.repeat(81), p),
    'a label for a missing shot': (p) => (p.labels[0].shot = 5, p),
    'a label outside its shot': (p) => (p.labels[0].end = 3, p),
    'a label with empty text': (p) => (p.labels[0].text = '', p),
    'a shot that is too long': (p) => (p.shots[0] = { ...p.shots[0], start: 0, event: 0, end: 61 }, p),
    'a highlight that is too long': (p) => ({ ...p, shots: Array.from({ length: 3 }, () => ({ source: 'a.mp4', start: 0, event: 0, end: 50 })) }),
  };

  for (const [name, change] of Object.entries(invalid)) {
    it(`rejects ${name}`, () => {
      assert.throws(() => validatePlan(change(validPlan())), PlanError);
    });
  }
});

const probeJson = (file) => {
  const run = spawnSync('ffprobe', [
    '-v', 'error', '-show_entries',
    'stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,sample_rate,channels:format=duration',
    '-of', 'json', file,
  ], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};

/** Decode audio through an ffmpeg analysis filter and return what it printed. */
const analyse = (file, filter, extra = []) => {
  const run = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', ...extra, '-i', file, '-vn', '-af', filter, '-f', 'null', '-'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stderr;
};

/** One decoded RGB frame at `time`, as raw bytes. */
const frameAt = (file, time) => {
  const run = spawnSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-ss', String(time), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { maxBuffer: 32 * 1024 * 1024 });
  assert.equal(run.status, 0, String(run.stderr));
  assert.equal(run.stdout.length, 1080 * 1920 * 3);
  return run.stdout;
};

/** Count accent-yellow pixels between two rows of a frame. */
const accentPixels = (frame, fromRow, toRow) => {
  let count = 0;
  for (let i = fromRow * 1080 * 3; i < toRow * 1080 * 3; i += 3) {
    if (frame[i] > 220 && frame[i + 1] > 170 && frame[i + 1] < 245 && frame[i + 2] < 100) count += 1;
  }
  return count;
};

describe('renderHighlight', () => {
  let dir;
  let mediaRoot;
  let workDir;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cutproof-render-'));
    mediaRoot = path.join(dir, 'media');
    workDir = path.join(dir, 'work');
    mkdirSync(mediaRoot);
    ffmpeg([
      '-f', 'lavfi', '-i', 'color=c=0x203060:s=640x360:r=30:d=3',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(mediaRoot, 'take.mp4'),
    ]);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('rejects bad plans and missing sources without creating any output', async () => {
    await assert.rejects(renderHighlight({ ...validPlan(), shots: [] }, { mediaRoot, workDir }), PlanError);

    const missing = validPlan();
    missing.shots[0].source = 'nowhere.mp4';
    await assert.rejects(renderHighlight(missing, { mediaRoot, workDir }), /source not found/);

    const past = validPlan();
    past.shots[1] = { source: 'take.mp4', start: 2.5, event: 2.8, end: 4 };
    past.words = [];
    past.labels = [];
    await assert.rejects(renderHighlight(past, { mediaRoot, workDir }), /lasts/);

    assert.equal(existsSync(workDir), false);
  });

  it('renders a 1080x1920 H.264/AAC short with captions, loudness and a silent freeze', async () => {
    const result = await renderHighlight(validPlan(), { mediaRoot, workDir });
    assert.equal(result.reviewStatus, 'pending');
    assert.ok(!path.isAbsolute(result.outputPath) && !path.isAbsolute(result.planPath));
    assert.ok(Math.abs(result.duration - 2.3) < 0.05, `duration ${result.duration}`);

    const video = path.join(workDir, result.outputPath);
    const info = probeJson(video);
    const v = info.streams.find((s) => s.codec_type === 'video');
    const a = info.streams.find((s) => s.codec_type === 'audio');
    assert.deepEqual([v.codec_name, v.width, v.height, v.pix_fmt, v.avg_frame_rate], ['h264', 1080, 1920, 'yuv420p', '30/1']);
    assert.deepEqual([a.codec_name, a.sample_rate], ['aac', '48000']);
    assert.ok(Math.abs(Number(info.format.duration) - result.duration) <= 0.1, `file lasts ${info.format.duration} s`);

    const bytes = readFileSync(video);
    assert.ok(bytes.indexOf('moov') > 0 && bytes.indexOf('moov') < bytes.indexOf('mdat'), 'moov atom is not at the front');

    // Audio is present, near -14 LUFS, and below the -1 dB true-peak ceiling.
    const loudness = analyse(video, 'ebur128=peak=true');
    const integrated = Number(/I:\s+(-?[\d.]+) LUFS/.exec(loudness.slice(loudness.lastIndexOf('Summary')))?.[1]);
    const peak = Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(loudness.slice(loudness.lastIndexOf('True peak')))?.[1]);
    assert.ok(Math.abs(integrated + 14) <= 3, `integrated loudness ${integrated} LUFS`);
    assert.ok(peak <= -1, `true peak ${peak} dBFS`);
    const tail = analyse(video, 'volumedetect', ['-ss', String(result.duration - 0.2)]);
    const tailMax = Number(/max_volume: (-?[\d.]+) dB/.exec(tail)?.[1] ?? -Infinity);
    assert.ok(tailMax < -60, `the frozen end is not silent (${tailMax} dB)`);

    // Timeline maps source time to output time one-to-one, with the freeze last.
    const [first, second, freeze] = result.timeline;
    assert.deepEqual([first.kind, first.outputStart, first.sourceStart], ['shot', 0, 0]);
    assert.ok(Math.abs(second.outputStart - first.outputEnd) < 1e-9);
    assert.ok(Math.abs(second.sourceStart - 1.5) < 1e-9 && Math.abs(second.eventOutput - (second.outputStart + 0.5)) < 0.04);
    assert.deepEqual([freeze.kind, freeze.outputStart], ['freeze', second.outputEnd]);
    assert.ok(Math.abs(freeze.outputEnd - result.duration) < 1e-9);

    // The folder holds only the video and the plan, and the plan records the same result.
    assert.deepEqual(readdirSync(path.dirname(video)).sort(), ['highlight.mp4', 'plan.json']);
    const record = JSON.parse(readFileSync(path.join(workDir, result.planPath), 'utf8'));
    assert.equal(record.reviewStatus, 'pending');
    assert.equal(record.outputPath, result.outputPath);
    assert.deepEqual(record.timeline, result.timeline);

    // "Wait" is spoken from 0.1 s to 0.5 s: the accent word shows then and is gone after the phrase ends.
    assert.ok(accentPixels(frameAt(video, 0.3), 1000, 1400) > 300, 'no highlighted caption at 0.3 s');
    assert.equal(accentPixels(frameAt(video, 0.97), 1000, 1400), 0);
    assert.equal(accentPixels(frameAt(video, 0.03), 1000, 1400), 0);
  });

  it('adds no caption when the plan has no words, and leaves nothing behind for an unreadable source', async () => {
    const silentPlan = validPlan();
    silentPlan.words = [];
    silentPlan.labels = [];
    silentPlan.endFreezeSeconds = 0;
    silentPlan.shots = [silentPlan.shots[0]];
    const result = await renderHighlight(silentPlan, { mediaRoot, workDir });
    assert.equal(accentPixels(frameAt(path.join(workDir, result.outputPath), 0.3), 1000, 1400), 0);
    assert.equal(result.timeline.length, 1);

    const before = readdirSync(workDir).sort();
    const broken = validPlan();
    broken.shots[0].source = 'junk.mp4';
    writeFileSync(path.join(mediaRoot, 'junk.mp4'), 'not media');
    await assert.rejects(renderHighlight(broken, { mediaRoot, workDir }));
    assert.deepEqual(readdirSync(workDir).sort(), before);
  });
});
