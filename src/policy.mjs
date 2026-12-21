// The clipping policy. This is the only file the overnight repair agent may change.

export const DEFAULT_POLICY = Object.freeze({
  windowSeconds: 1,
  minScore: 2,
  weights: Object.freeze({ loudness: 1, motion: 1, silence: 1, speech: 1 }),
  lookbackSeconds: 12,
  reactionPaddingSeconds: 2,
  mergeGapSeconds: 6,
  maxClipSeconds: 45,
  maxCandidates: 10,
});

const BOUNDS = {
  windowSeconds: [0.25, 5],
  minScore: [0.5, 10],
  lookbackSeconds: [0, 60],
  reactionPaddingSeconds: [0, 15],
  mergeGapSeconds: [0, 30],
  maxClipSeconds: [5, 120],
  maxCandidates: [1, 50],
};
const WEIGHT_KINDS = ['loudness', 'motion', 'silence', 'speech'];
const WEIGHT_BOUNDS = [0, 5];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkNumber(name, value, [min, max]) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`policy.${name} must be a finite number`);
  }
  if (value < min || value > max) {
    throw new RangeError(`policy.${name} must be between ${min} and ${max}, got ${value}`);
  }
}

function checkKeys(name, value, allowed) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`unknown ${name} key "${key}"`);
  }
  for (const key of allowed) {
    if (!(key in value)) throw new TypeError(`missing ${name} key "${key}"`);
  }
}

/** Return a frozen copy of a valid policy or throw a descriptive error. */
export function validatePolicy(policy) {
  if (!isObject(policy)) throw new TypeError('policy must be an object');
  checkKeys('policy', policy, [...Object.keys(BOUNDS), 'weights']);

  for (const [name, bounds] of Object.entries(BOUNDS)) checkNumber(name, policy[name], bounds);
  if (!Number.isInteger(policy.maxCandidates)) throw new TypeError('policy.maxCandidates must be an integer');

  if (!isObject(policy.weights)) throw new TypeError('policy.weights must be an object');
  checkKeys('weights', policy.weights, WEIGHT_KINDS);
  for (const kind of WEIGHT_KINDS) checkNumber(`weights.${kind}`, policy.weights[kind], WEIGHT_BOUNDS);
  if (WEIGHT_KINDS.every((kind) => policy.weights[kind] === 0)) {
    throw new RangeError('policy.weights must include at least one non-zero weight');
  }

  if (policy.lookbackSeconds + policy.reactionPaddingSeconds > policy.maxClipSeconds) {
    throw new RangeError('policy.lookbackSeconds plus reactionPaddingSeconds must not exceed maxClipSeconds');
  }
  return Object.freeze({ ...policy, weights: Object.freeze({ ...policy.weights }) });
}
