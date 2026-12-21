import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect, verify } from '../src/media.mjs';

const aligned = { gop: 5, start: 5, duration: 4, event: 8 };
const nonaligned = { gop: 5, start: 7, duration: 4, event: 8 };

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'cutproof-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('aligned start: fast copy keeps the event and every frame', () => {
  withDir((dir) => {
    const r = inspect(dir, aligned);
    assert.equal(r.expected.length, 4 * 30);
    assert.deepEqual(r.actual, r.expected);
    assert.equal(r.eventKept, true);
    assert.equal(r.exact, true);
  });
});

test('nonaligned start: fast copy loses the event, accurate re-encode recovers it', () => {
  withDir((dir) => {
    const bad = inspect(dir, nonaligned);
    assert.equal(bad.eventKept, false);
    assert.equal(bad.exact, false);

    const copy = verify(dir, nonaligned, 'copy');
    assert.deepEqual(copy.actual, bad.actual);

    const fixed = verify(dir, nonaligned, 'accurate');
    assert.equal(fixed.eventKept, true);
    assert.equal(fixed.exact, true);
    assert.deepEqual(fixed.actual, fixed.expected);
  });
});

test('input-seek copy with make_zero keeps preroll: starts earlier, event kept, range not exact', () => {
  withDir((dir) => {
    const r = verify(dir, nonaligned, 'input-seek-make-zero');
    assert.ok(r.firstSourceFrame < nonaligned.start * 30, `first frame ${r.firstSourceFrame} should precede start`);
    assert.equal(r.eventKept, true);
    assert.equal(r.exact, false);
  });
});

test('invalid specs are rejected', () => {
  withDir((dir) => {
    const bad = [
      undefined,
      {},
      { ...aligned, gop: 0 },
      { ...aligned, gop: 13 }, // gop limited to 12 s
      { ...aligned, start: 1.5 },
      { ...aligned, start: '5' },
      { ...aligned, start: -1 },
      { ...aligned, duration: 0 },
      { ...aligned, event: 4 }, // before start
      { ...aligned, event: 9 }, // end is exclusive
      { ...aligned, start: 10, event: 10 }, // runs past the 12 s source
    ];
    for (const spec of bad) assert.throws(() => inspect(dir, spec), /spec|invalid/i, JSON.stringify(spec));
    assert.throws(() => verify(dir, aligned, 'bogus'), /strategy/i);
  });
});

test('missing ffmpeg binary fails loudly', () => {
  withDir((dir) => {
    const old = process.env.CUTPROOF_FFMPEG;
    process.env.CUTPROOF_FFMPEG = join(dir, 'no-such-ffmpeg');
    try {
      assert.throws(() => inspect(dir, aligned), /ffmpeg/i);
    } finally {
      if (old === undefined) delete process.env.CUTPROOF_FFMPEG;
      else process.env.CUTPROOF_FFMPEG = old;
    }
  });
});
