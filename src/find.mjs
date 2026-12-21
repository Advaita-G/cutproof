import { DEFAULT_POLICY, validatePolicy } from './policy.mjs';
import { segmentsOf } from './transcript.mjs';

// Detection constants. Tunable behaviour lives in policy.mjs.
const Z_CUE = 2; // local spreads above normal before a window counts as a cue
const Z_CAP = 8;
const NEIGHBOURHOOD_SECONDS = 15; // each side, used as the local baseline
const SPREAD_FLOOR = { loudness: 3, motion: 0.02 }; // dB, fraction of full scale
const SILENCE_DROP_DB = 12;
const SILENCE_MAX_DB = 48;
const ACTIVITY_SECONDS = 3;
const LAUGHTER = /\bha(?:\s?ha)+\b|\blaugh\w*|\blol\b|\blmao\b/i;
const EXCLAMATION = /!|\b(?:no way|oh my god|omg|wow)\b/i;

// Strength of one cue. A lone cue stays below the default minScore, so a
// candidate needs two kinds of evidence or an unusually strong pair.
const strength = (kind, value) => {
  if (kind === 'silence') return Math.min(value, SILENCE_MAX_DB) / 30;
  if (kind === 'speech') return value / 2;
  return Math.min(value, Z_CAP) / 5;
};

const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** How far each value sits above its local neighbourhood, in robust spreads. */
function localZ(values, radius, floor) {
  return values.map((value, i) => {
    if (value === null) return null;
    const near = [];
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j += 1) {
      if (j !== i && values[j] !== null) near.push(values[j]);
    }
    if (near.length < 3) return null;
    const centre = median(near);
    const spread = Math.max(1.4826 * median(near.map((v) => Math.abs(v - centre))), floor);
    return (value - centre) / spread;
  });
}

function checkInput({ id, duration, windows, transcript }) {
  if (typeof id !== 'string' || id === '') throw new TypeError('id must be a non-empty string');
  if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('duration must be a positive number');
  if (!Array.isArray(windows)) throw new TypeError('windows must be an array');
  if (!Array.isArray(transcript)) throw new TypeError('transcript must be an array when given');
  for (const w of windows) {
    if (!Number.isFinite(w?.start) || !Number.isFinite(w?.end) || w.start < 0 || w.end <= w.start || w.start >= duration) {
      throw new RangeError(`invalid window ${JSON.stringify(w)}`);
    }
    for (const key of ['rmsDb', 'motion']) {
      if (w[key] !== null && !Number.isFinite(w[key])) throw new TypeError(`window ${key} must be a number or null`);
    }
  }
  for (const s of transcript) {
    if (!Number.isFinite(s?.start) || !Number.isFinite(s?.end) || s.end <= s.start || typeof s.text !== 'string') {
      throw new TypeError(`invalid transcript segment ${JSON.stringify(s)}`);
    }
  }
}

function detectCues(windows, transcript, policy, duration) {
  const radius = Math.ceil(NEIGHBOURHOOD_SECONDS / policy.windowSeconds);
  const lookback = Math.ceil(ACTIVITY_SECONDS / policy.windowSeconds);
  const loud = windows.map((w) => w.rmsDb);
  const zLoud = localZ(loud, radius, SPREAD_FLOOR.loudness);
  const zMove = localZ(windows.map((w) => w.motion), radius, SPREAD_FLOOR.motion);
  const cues = [];

  windows.forEach((w, i) => {
    const add = (kind, value) => cues.push({ kind, time: w.start, end: Math.min(w.end, duration), value });
    if (zLoud[i] >= Z_CUE) add('loudness', zLoud[i]);
    if (zMove[i] >= Z_CUE) add('motion', zMove[i]);

    // Sudden silence: after activity the level falls well below both the last few
    // windows and the local norm, so a burst simply fading back to normal is not one.
    const before = [];
    let active = false;
    for (let j = Math.max(0, i - lookback); j < i; j += 1) {
      active ||= zLoud[j] >= Z_CUE || zMove[j] >= Z_CUE;
      if (loud[j] !== null) before.push(loud[j]);
    }
    if (active && zLoud[i] <= -Z_CUE && before.length > 0) {
      const drop = median(before) - loud[i];
      if (drop >= SILENCE_DROP_DB) add('silence', drop);
    }
  });

  for (const s of transcript) {
    if (s.start >= duration) continue;
    const value = LAUGHTER.test(s.text) ? 2 : EXCLAMATION.test(s.text) ? 1 : 0;
    if (value) cues.push({ kind: 'speech', time: s.start, end: Math.min(s.end, duration), value });
  }
  return cues;
}

/** Group cues whose gap is at most mergeGap into one detection. */
function group(cues, mergeGap) {
  const sorted = [...cues].sort((a, b) => a.time - b.time || a.kind.localeCompare(b.kind));
  const groups = [];
  for (const cue of sorted) {
    const last = groups[groups.length - 1];
    if (last && cue.time <= last.end + mergeGap) {
      last.cues.push(cue);
      last.end = Math.max(last.end, cue.end);
    } else {
      groups.push({ cues: [cue], end: cue.end });
    }
  }
  return groups;
}

/** Start of the transcript sentence that straddles `raw`, else the next one before the first cue. */
function snapStart(raw, firstCue, earliest, sentences) {
  const straddling = sentences.find((s) => s.start < raw && raw < s.end);
  if (straddling && straddling.start >= earliest) return straddling.start;
  const next = sentences.find((s) => s.start >= raw && s.start < firstCue);
  return next ? next.start : raw;
}

function shape(detection, { duration, policy, sentences }) {
  let event = detection.cues[0];
  let top = -1;
  const best = {};
  for (const cue of detection.cues) {
    const s = strength(cue.kind, cue.value);
    best[cue.kind] = Math.max(best[cue.kind] ?? 0, s);
    if (s * policy.weights[cue.kind] > top) {
      top = s * policy.weights[cue.kind];
      event = cue;
    }
  }
  const score = Object.entries(best).reduce((sum, [kind, s]) => sum + s * policy.weights[kind], 0);

  const firstCue = detection.cues[0].time;
  const end = Math.min(duration, detection.end + policy.reactionPaddingSeconds, event.time + policy.maxClipSeconds / 2);
  const earliest = Math.max(0, end - policy.maxClipSeconds);
  const raw = Math.max(earliest, firstCue - policy.lookbackSeconds);
  const start = snapStart(raw, firstCue, earliest, sentences);

  return {
    start,
    event: event.time,
    end,
    score: round(score, 3),
    cues: detection.cues.map(({ kind, time, value }) => ({ kind, time, value: round(value, 2) })),
  };
}

/**
 * Find highlight candidates in one recording from precomputed signals.
 * Pure: the same input and policy always give the same output.
 */
export function findMoments({ id, duration, windows, transcript: saved = [] }, policy = DEFAULT_POLICY) {
  const checked = validatePolicy(policy);
  const transcript = segmentsOf(saved);
  checkInput({ id, duration, windows, transcript });

  const sentences = [...transcript].sort((a, b) => a.start - b.start);
  const cues = detectCues(windows, transcript, checked, duration);
  if (cues.length === 0) {
    return { candidates: [], rejected: [], reason: 'no window stands out from its local surroundings' };
  }

  const shaped = group(cues, checked.mergeGapSeconds)
    .map((detection) => shape(detection, { duration, policy: checked, sentences }))
    .sort((a, b) => b.score - a.score || a.start - b.start);

  const candidates = [];
  const rejected = [];
  for (const moment of shaped) {
    const kinds = [...new Set(moment.cues.map((c) => c.kind))].join('+');
    const reject = (reason) => rejected.push({ start: moment.start, event: moment.event, end: moment.end, score: moment.score, reason });
    if (moment.score < checked.minScore) {
      reject(`score ${moment.score} is below minScore ${checked.minScore} (evidence: ${kinds})`);
    } else if (candidates.some((c) => moment.start < c.end && c.start < moment.end)) {
      reject('overlaps a higher-scoring candidate');
    } else if (candidates.length >= checked.maxCandidates) {
      reject(`ranked below maxCandidates ${checked.maxCandidates}`);
    } else {
      candidates.push({ id: `${id}-${Math.round(moment.event * 1000)}`, sourceId: id, ...moment });
    }
  }

  const reason = candidates.length > 0
    ? `${candidates.length} candidate(s) found`
    : `${rejected.length} detection(s) found but none reached minScore ${checked.minScore}`;
  return { candidates, rejected, reason };
}
