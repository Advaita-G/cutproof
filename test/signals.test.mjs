import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findMoments } from '../src/find.mjs';
import { DEFAULT_POLICY } from '../src/policy.mjs';
import { probe, readSignals } from '../src/signals.mjs';

const ffmpeg = (args) => {
  const run = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], { encoding: 'utf8' });
  assert.equal(run.status, 0, `ffmpeg failed: ${run.stderr || run.error}`);
};

describe('FFmpeg signals', () => {
  let dir;
  let burst;
  let silent;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cutproof-signals-'));
    burst = path.join(dir, 'burst.mp4');
    silent = path.join(dir, 'silent.mp4');
    // 12 s of quiet tone with a loud burst from 8 s to 9 s, over moving test video.
    ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:duration=12',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=12',
      '-af', "volume='if(between(t,8,9),1,0.02)':eval=frame",
      '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', burst,
    ]);
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:duration=4', '-c:v', 'mpeg4', '-an', silent]);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('locates a loud burst within one window', async () => {
    const info = await probe(burst);
    assert.ok(Math.abs(info.duration - 12) < 0.5);
    assert.ok(info.hasAudio && info.hasVideo);

    const { duration, windows } = await readSignals(burst, { windowSeconds: 1 });
    assert.equal(windows.length, 12);
    const loudest = windows.reduce((a, b) => (b.rmsDb > a.rmsDb ? b : a));
    assert.ok(Math.abs(loudest.start - 8) <= 1, `loudest window starts at ${loudest.start}`);
    assert.ok(windows.every((w) => Number.isFinite(w.rmsDb) && w.motion !== undefined));

    // A single loud cue is below the default score, so lower the bar for this one-cue clip.
    const result = findMoments({ id: 'burst', duration, windows }, { ...DEFAULT_POLICY, minScore: 1 });
    const events = result.candidates.map((c) => c.event);
    assert.ok(events.some((event) => Math.abs(event - 8) <= 1), `events at ${events}`);
  });

  it('reports null loudness for a video without audio', async () => {
    const { windows } = await readSignals(silent, { windowSeconds: 1 });
    assert.ok(windows.length >= 4);
    assert.ok(windows.every((w) => w.rmsDb === null));
    assert.ok(windows.some((w) => typeof w.motion === 'number' && w.motion > 0));
  });

  it('refuses URLs and missing files', async () => {
    await assert.rejects(readSignals('http://example.com/a.mp4'), /only local files/);
    await assert.rejects(probe(path.join(dir, 'missing.mp4')), /not a readable file/);
    await assert.rejects(readSignals(burst, { windowSeconds: 0 }), RangeError);
  });

  it('reports ffprobe failures for non-media input', async () => {
    const junk = path.join(dir, 'junk.mp4');
    writeFileSync(junk, 'not media');
    await assert.rejects(probe(junk), /ffprobe exited with/);
  });
});
