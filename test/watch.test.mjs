import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { frameTimes, inspectClip, parseFacts } from '../src/watch.mjs';

const program = (command, args) => {
  const run = spawnSync(command, args, { encoding: 'utf8' });
  assert.equal(run.status, 0, `${command} failed: ${run.stderr || run.error}`);
  return run.stdout;
};

describe('clip facts', () => {
  it('looks at 12 moments across the clip and 6 in its last three seconds', () => {
    const times = frameTimes(24);
    assert.equal(times.length, 18);
    assert.deepEqual(times.slice(0, 2), [1, 3]);
    assert.deepEqual(times.slice(12), [21.25, 21.75, 22.25, 22.75, 23.25, 23.75]);
    assert.ok(frameTimes(2).every((t) => t >= 0 && t < 2));
  });

  it('reads the ffmpeg log, including silence that never ends', () => {
    const log = [
      '[silencedetect @ 0x1] silence_start: -0.01',
      '[silencedetect @ 0x1] silence_end: 1.5 | silence_duration: 1.51',
      '[blackdetect @ 0x2] black_start:0 black_end:0.4 black_duration:0.4',
      '[silencedetect @ 0x1] silence_start: 18.2',
      '  Integrated loudness:\n    I:         -14.3 LUFS\n    Threshold: -24.5 LUFS',
    ].join('\n');
    assert.deepEqual(parseFacts(log, 20), {
      duration: 20, loudnessLufs: -14.3, silentSpans: [{ start: 0, end: 1.5 }, { start: 18.2, end: 20 }], blackSpans: [{ start: 0, end: 0.4 }],
    });
    assert.equal(parseFacts('', 20).loudnessLufs, null, 'an unmeasured value is not invented');
  });
});

describe('inspectClip with FFmpeg', () => {
  let dir;
  let clip;
  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cutproof-watch-'));
    clip = path.join(dir, 'highlight.mp4');
    // One black second, then a moving picture; a tone that stops after two seconds.
    program('ffmpeg', [
      '-nostdin', '-v', 'error', '-y', '-filter_complex',
      "color=c=black:s=108x192:r=10:d=1,format=yuv420p,setsar=1[a];testsrc=size=108x192:rate=10:duration=3,format=yuv420p,setsar=1[b];[a][b]concat=n=2:v=1:a=0[v];sine=frequency=440:duration=4,volume=0:enable='gt(t,2)'[s]",
      '-map', '[v]', '-map', '[s]', '-c:v', 'mpeg4', '-c:a', 'aac', clip,
    ]);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('makes one JPEG contact sheet and measures the clip', async () => {
    const renderPlan = { shots: [{ start: 5, end: 9 }], words: [{ shot: 0, start: 5.5, end: 6, text: 'hey' }] };
    const { sheet, facts } = await inspectClip(clip, renderPlan);
    assert.equal(path.dirname(sheet), dir);
    assert.deepEqual([...readFileSync(sheet).subarray(0, 2)], [0xff, 0xd8]);
    const size = program('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', sheet]).trim();
    assert.equal(size, '1620,1440');

    assert.ok(Math.abs(facts.duration - 4) < 0.3);
    assert.ok(facts.loudnessLufs < 0 && facts.loudnessLufs > -60);
    assert.ok(facts.blackSpans.some((s) => s.start < 0.2 && Math.abs(s.end - 1) < 0.3), JSON.stringify(facts.blackSpans));
    assert.ok(facts.silentSpans.some((s) => Math.abs(s.start - 2) < 0.3 && s.end > 3.5), JSON.stringify(facts.silentSpans));
    assert.deepEqual([facts.firstWordAt, facts.lastWordEnd], [0.5, 1]);
    assert.equal(facts.contactSheet.frameTimes.length, 18);
  });
});
