import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findMoments } from '../src/find.mjs';
import { DEFAULT_POLICY } from '../src/policy.mjs';

// One-second windows with a little jitter; `patch(i)` overrides single windows.
const make = (count, patch = () => ({}), base = -30) =>
  Array.from({ length: count }, (_, i) => ({
    start: i,
    end: i + 1,
    rmsDb: base + (i % 3) * 0.5,
    motion: 0.02 + (i % 2) * 0.005,
    ...patch(i),
  }));
const between = (i, from, to) => i >= from && i < to;
const kinds = (candidate) => new Set(candidate.cues.map((c) => c.kind));

function assertInvariants(result, duration) {
  for (const c of result.candidates) {
    assert.ok(0 <= c.start && c.start <= c.event && c.event < c.end && c.end <= duration, JSON.stringify(c));
    assert.ok(c.end - c.start <= DEFAULT_POLICY.maxClipSeconds);
  }
}

describe('findMoments', () => {
  it('keeps the setup sentence when the laughter is delayed', () => {
    const duration = 120;
    const input = {
      id: 'stream-a',
      duration,
      // A quiet recording: the laugh is only 20 dB above a -55 dB floor.
      windows: make(duration, (i) => (between(i, 60, 63) ? { rmsDb: -35 } : {}), -55),
      transcript: [
        { start: 47, end: 52, text: 'I bet I can land this perfectly.' },
        { start: 60, end: 63, text: 'Ha ha ha!' },
      ],
    };
    const result = findMoments(input);
    assert.deepEqual(findMoments({ ...input, transcript: { segments: input.transcript } }), result, 'the saved {segments} shape reads the same');
    assert.equal(result.candidates.length, 1);
    const [moment] = result.candidates;
    assert.equal(moment.sourceId, 'stream-a');
    assert.equal(moment.event, 60);
    assert.equal(moment.start, 47, 'starts at the setup sentence, not at the laugh');
    assert.ok(moment.end >= 63);
    assert.deepEqual([...kinds(moment)].sort(), ['loudness', 'speech']);
    assertInvariants(result, duration);
  });

  it('finds a silent reaction through motion and silence', () => {
    const duration = 60;
    const windows = make(duration, (i) => ({
      ...(between(i, 30, 32) ? { motion: 0.3 } : {}),
      ...(between(i, 32, 35) ? { rmsDb: -75 } : {}),
    }));
    const result = findMoments({ id: 'quiet', duration, windows });
    assert.equal(result.candidates.length, 1);
    const [moment] = result.candidates;
    assert.ok(kinds(moment).has('motion') && kinds(moment).has('silence'));
    assert.ok(!kinds(moment).has('loudness'), 'no audio peak was involved');
    assert.ok(moment.event >= 30 && moment.event < 32);
    assert.ok(moment.cues.find((c) => c.kind === 'silence').time >= 32);
    assertInvariants(result, duration);
  });

  it('reports overlapping detections once', () => {
    const duration = 120;
    const windows = make(duration, (i) => {
      if (between(i, 40, 43)) return { rmsDb: -5, motion: 0.3 };
      if (i === 45) return { rmsDb: -5 }; // second loud burst inside the same incident
      if (between(i, 80, 83)) return { rmsDb: -5, motion: 0.3 };
      return {};
    });
    const result = findMoments({ id: 'twice', duration, windows });
    assert.equal(result.candidates.length, 2);
    const [first, second] = result.candidates.sort((a, b) => a.event - b.event);
    assert.ok(first.event >= 40 && first.event < 43);
    assert.ok(first.cues.some((c) => c.time === 45), 'the later burst merged into the first incident');
    assert.ok(second.event >= 80 && second.event < 83);
    assert.equal(new Set(result.candidates.map((c) => c.id)).size, 2);
    assertInvariants(result, duration);
  });

  it('returns nothing and a reason for a flat recording', () => {
    const result = findMoments({ id: 'flat', duration: 60, windows: make(60) });
    assert.deepEqual(result.candidates, []);
    assert.deepEqual(result.rejected, []);
    assert.match(result.reason, /no window stands out/);
  });

  it('rejects a lone loud shout with its reason', () => {
    const windows = make(60, (i) => (i === 30 ? { rmsDb: -5 } : {}));
    const result = findMoments({ id: 'decoy', duration: 60, windows });
    assert.deepEqual(result.candidates, []);
    assert.equal(result.rejected.length, 1);
    assert.match(result.rejected[0].reason, /below minScore/);
    assert.match(result.reason, /none reached minScore/);
  });

  it('does not invent audio evidence when audio is missing', () => {
    const windows = make(60, (i) => ({ rmsDb: null, ...(between(i, 30, 32) ? { motion: 0.3 } : {}) }));
    const result = findMoments({ id: 'mute', duration: 60, windows });
    assert.ok(result.candidates.every((c) => !kinds(c).has('loudness') && !kinds(c).has('silence')));
  });

  it('is deterministic and clamps to the recording', () => {
    const duration = 50;
    const windows = make(duration, (i) => (between(i, 0, 2) || between(i, 48, 50) ? { rmsDb: -5, motion: 0.3 } : {}));
    const first = findMoments({ id: 'edges', duration, windows });
    const second = findMoments({ id: 'edges', duration, windows: structuredClone(windows) });
    assert.deepEqual(first, second);
    assert.equal(first.candidates.length, 2);
    assertInvariants(first, duration);
  });

  it('honours maxCandidates and rejects bad input', () => {
    const windows = make(120, (i) => (between(i, 20, 23) || between(i, 80, 83) ? { rmsDb: -5, motion: 0.3 } : {}));
    const policy = { ...DEFAULT_POLICY, maxCandidates: 1 };
    const result = findMoments({ id: 'cap', duration: 120, windows }, policy);
    assert.equal(result.candidates.length, 1);
    assert.match(result.rejected[0].reason, /maxCandidates/);

    assert.throws(() => findMoments({ id: 'x', duration: 0, windows }), RangeError);
    assert.throws(() => findMoments({ id: 'x', duration: 120, windows }, { ...DEFAULT_POLICY, minScore: NaN }), TypeError);
  });
});
