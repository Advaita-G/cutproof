import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_POLICY, validatePolicy } from '../src/policy.mjs';

const withChange = (changes) => ({ ...DEFAULT_POLICY, weights: { ...DEFAULT_POLICY.weights }, ...changes });

describe('validatePolicy', () => {
  it('accepts the default policy', () => {
    assert.deepEqual(validatePolicy(DEFAULT_POLICY), DEFAULT_POLICY);
  });

  it('rejects unknown and missing keys', () => {
    assert.throws(() => validatePolicy(withChange({ surprise: 1 })), /unknown policy key "surprise"/);
    assert.throws(() => validatePolicy(withChange({ weights: { ...DEFAULT_POLICY.weights, bonus: 1 } })), /unknown weights key "bonus"/);
    const { minScore, ...rest } = DEFAULT_POLICY;
    assert.throws(() => validatePolicy(rest), /missing policy key "minScore"/);
  });

  it('enforces hard bounds on every scalar', () => {
    const outOfRange = {
      windowSeconds: [0.1, 6],
      minScore: [0.1, 11],
      lookbackSeconds: [-1, 61],
      reactionPaddingSeconds: [-1, 16],
      mergeGapSeconds: [-1, 31],
      maxClipSeconds: [4, 121],
      maxCandidates: [0, 51],
    };
    for (const [key, values] of Object.entries(outOfRange)) {
      for (const value of values) {
        assert.throws(() => validatePolicy(withChange({ [key]: value })), RangeError, `${key}=${value}`);
      }
    }
    for (const kind of Object.keys(DEFAULT_POLICY.weights)) {
      for (const value of [-0.1, 5.1]) {
        const weights = { ...DEFAULT_POLICY.weights, [kind]: value };
        assert.throws(() => validatePolicy(withChange({ weights })), RangeError, `${kind}=${value}`);
      }
    }
  });

  it('rejects non-finite and non-numeric values', () => {
    for (const bad of [NaN, Infinity, -Infinity, '1', null, undefined]) {
      assert.throws(() => validatePolicy(withChange({ minScore: bad })), TypeError, String(bad));
      assert.throws(
        () => validatePolicy(withChange({ weights: { ...DEFAULT_POLICY.weights, motion: bad } })),
        TypeError,
        String(bad),
      );
    }
    assert.throws(() => validatePolicy(withChange({ maxCandidates: 2.5 })), /integer/);
  });

  it('rejects all-zero weights and lookback beyond the clip budget', () => {
    const zero = { loudness: 0, motion: 0, silence: 0, speech: 0 };
    assert.throws(() => validatePolicy(withChange({ weights: zero })), /non-zero weight/);
    assert.throws(
      () => validatePolicy(withChange({ lookbackSeconds: 30, reactionPaddingSeconds: 10, maxClipSeconds: 20 })),
      /must not exceed maxClipSeconds/,
    );
  });

  it('rejects non-objects', () => {
    for (const bad of [null, undefined, 3, 'x', []]) assert.throws(() => validatePolicy(bad), TypeError);
  });
});
