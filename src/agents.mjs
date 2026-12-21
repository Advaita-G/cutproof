import { MODEL_ID } from './model.mjs';
import { validatePolicy } from './policy.mjs';

// The six stages that make a real model decision. Each has instructions that
// fix one JSON reply, and a validator that rejects a reply the stage cannot use.

export const MISTAKES = ['late_start', 'early_end', 'dead_time', 'wrong_event', 'audio', 'caption', 'other'];
export const RECUT_EDITS = ['start_earlier', 'start_later', 'end_later', 'end_earlier'];
export const MAX_RECUT_SECONDS = 8;
export const MAX_PICKS = 3;
export const TUNABLE = ['minScore', 'lookbackSeconds', 'reactionPaddingSeconds', 'mergeGapSeconds', 'maxClipSeconds', 'maxCandidates',
  'weights.loudness', 'weights.motion', 'weights.silence', 'weights.speech'];

export const isHold = (decision) => typeof decision?.hold === 'string';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/** Return a copy of a policy with one parameter (such as "weights.speech") set to a value. */
export function withParameter(policy, parameter, value) {
  const [group, key] = parameter.split('.');
  if (key === undefined) return { ...policy, [group]: value };
  return { ...policy, [group]: { ...policy[group], [key]: value } };
}

function checkList(problems, name, value, each) {
  if (!Array.isArray(value)) {
    problems.push(`${name} must be an array`);
    return;
  }
  value.forEach((item, i) => each(item, `${name}[${i}]`));
}

function validateScout(value, brief) {
  const problems = [];
  const ids = new Set(brief.recordings.map((r) => r.id));
  const topics = new Set(['no-trend-signal', ...brief.trends.map((t) => t.topic)]);
  const seen = new Set();
  if (!['found', 'none'].includes(value.trendSignal)) problems.push('trendSignal must be "found" or "none"');
  checkList(problems, 'select', value.select, (item, name) => {
    if (!ids.has(item?.recordingId)) problems.push(`${name}.recordingId is not a queued recording`);
    if (seen.has(item?.recordingId)) problems.push(`${name}.recordingId is repeated`);
    seen.add(item?.recordingId);
    if (!topics.has(item?.topic)) problems.push(`${name}.topic must be a supplied trend topic or "no-trend-signal"`);
    if (!isText(item?.reason)) problems.push(`${name}.reason must be text`);
  });
  checkList(problems, 'skip', value.skip, (item, name) => {
    if (!ids.has(item?.recordingId)) problems.push(`${name}.recordingId is not a queued recording`);
    if (seen.has(item?.recordingId)) problems.push(`${name}.recordingId is also selected or repeated`);
    seen.add(item?.recordingId);
    if (!isText(item?.reason)) problems.push(`${name}.reason must be text`);
  });
  if (Array.isArray(value.select) && value.select.length > brief.maxRecordings) problems.push(`select has more than ${brief.maxRecordings} recordings`);
  if (seen.size !== ids.size) problems.push('every queued recording must be either selected or skipped');
  return problems;
}

function validateAnalyst(value, brief) {
  const problems = [];
  const ids = new Set(brief.examples.map((e) => e.id));
  const observed = {};
  for (const example of brief.examples) {
    for (const [feature, number] of Object.entries(example.features)) (observed[feature] ??= []).push(number);
  }
  checkList(problems, 'rules', value.rules, (rule, name) => {
    const values = observed[rule?.feature];
    if (!values) return problems.push(`${name}.feature is not a measured feature`);
    const [low, high] = [Math.min(...values), Math.max(...values)];
    const inRange = (n) => isNumber(n) && n >= low && n <= high;
    if (!['between', 'atMost', 'atLeast'].includes(rule.kind)) problems.push(`${name}.kind must be between, atMost or atLeast`);
    if (rule.kind !== 'atMost' && !inRange(rule.min)) problems.push(`${name}.min must be a number within the measured range ${low}..${high}`);
    if (rule.kind !== 'atLeast' && !inRange(rule.max)) problems.push(`${name}.max must be a number within the measured range ${low}..${high}`);
    if (rule.kind === 'between' && rule.min > rule.max) problems.push(`${name}.min is above max`);
    checkList(problems, `${name}.evidenceIds`, rule.evidenceIds, (id, idName) => {
      if (!ids.has(id)) problems.push(`${idName} is not an example id`);
    });
    if (Array.isArray(rule.evidenceIds) && rule.evidenceIds.length === 0) problems.push(`${name}.evidenceIds is empty`);
    if (!isText(rule.note)) problems.push(`${name}.note must be text`);
  });
  return problems;
}

function validateClipper(value, brief) {
  const problems = [];
  const byId = new Map(brief.candidates.map((c) => [c.id, c]));
  const seen = new Set();
  if (!isText(value.reason)) problems.push('reason must be text');
  checkList(problems, 'picks', value.picks, (pick, name) => {
    const candidate = byId.get(pick?.candidateId);
    if (!candidate) return problems.push(`${name}.candidateId is not a candidate`);
    if (seen.has(candidate.id)) problems.push(`${name}.candidateId is repeated`);
    seen.add(candidate.id);
    const start = pick.start ?? candidate.start;
    const end = pick.end ?? candidate.end;
    if (!isNumber(start) || !isNumber(end) || start < candidate.start || end > candidate.end || !(start <= candidate.event && candidate.event < end)) {
      problems.push(`${name} must keep the event inside a window within ${candidate.start}..${candidate.end}`);
    }
  });
  if (Array.isArray(value.picks)) {
    if (value.picks.length > MAX_PICKS) problems.push(`picks has more than ${MAX_PICKS} moments`);
    if (value.picks.length === 0 && brief.candidates.length > 0 && !isText(value.reason)) problems.push('an empty pick needs a reason');
    if (value.picks.length > 0 && (!isText(value.title) || value.title.length > 100)) problems.push('title must be text of at most 100 characters');
  }
  if (value.captionHint !== undefined && !isText(value.captionHint)) problems.push('captionHint must be text when present');
  return problems;
}

function validateReviewer(value, brief) {
  const problems = [];
  if (!['accept', 'recut', 'hold'].includes(value.verdict)) problems.push('verdict must be accept, recut or hold');
  if (!isText(value.reason)) problems.push('reason must be text');
  if (value.timestamp !== null && !(isNumber(value.timestamp) && value.timestamp >= 0)) problems.push('timestamp must be seconds in the clip or null');
  if (value.mistake !== null && !MISTAKES.includes(value.mistake)) problems.push(`mistake must be null or one of ${MISTAKES.join(', ')}`);
  if (value.verdict !== 'accept' && value.mistake === null) problems.push('a recut or hold must name the mistake');
  if (value.verdict === 'recut') {
    const { recut } = value;
    if (!brief.recutAllowed) problems.push('no recut is allowed any more');
    else if (!isObject(recut)) problems.push('recut must say which shot to change and how');
    else {
      if (!Number.isInteger(recut.shot) || recut.shot < 0 || recut.shot >= brief.plan.shots.length) problems.push('recut.shot is not a shot of the plan');
      if (!RECUT_EDITS.includes(recut.edit)) problems.push(`recut.edit must be one of ${RECUT_EDITS.join(', ')}`);
      if (!isNumber(recut.seconds) || recut.seconds < 0.25 || recut.seconds > MAX_RECUT_SECONDS) problems.push(`recut.seconds must be between 0.25 and ${MAX_RECUT_SECONDS}`);
    }
  }
  return problems;
}

function validateFixer(value, brief) {
  const problems = [];
  const mistake = brief.mistakes.find((m) => m.kind === value.mistake);
  if (!mistake || mistake.count < 2) problems.push('mistake must be one that happened at least twice');
  if (!brief.allowedParameters.includes(value.parameter)) return [...problems, `parameter must be one of ${brief.allowedParameters.join(', ')}`];
  if (!isNumber(value.value)) return [...problems, 'value must be a number'];
  try {
    validatePolicy(withParameter(brief.policy, value.parameter, value.value));
  } catch (error) {
    problems.push(error.message);
  }
  if (!isText(value.hypothesis) || !isText(value.expected)) problems.push('hypothesis and expected must be text');
  return problems;
}

function validateChecker(value) {
  const problems = [];
  if (!['keep', 'reject'].includes(value.decision)) problems.push('decision must be keep or reject');
  if (!isText(value.reason)) problems.push('reason must be text');
  if (!Array.isArray(value.evidence) || value.evidence.length === 0 || !value.evidence.every(isText)) problems.push('evidence must list the measured results relied on');
  return problems;
}

export const AGENTS = {
  scout: {
    id: 'scout',
    name: 'Trend Scout',
    validate: validateScout,
    instructions: `You are the Trend Scout of an overnight stream-clipping system. You get queued recordings (id, session, credit) and supplied trend data (topic, url, date, support).
Choose which recordings to work on tonight, at most maxRecordings, and a topic for each. A topic must be one of the supplied trend topics, or "no-trend-signal" when none fits. Never invent a trend or a link.
Reply with one JSON object: {"trendSignal":"found"|"none","select":[{"recordingId":"","topic":"","reason":""}],"skip":[{"recordingId":"","reason":""}]}. Every queued recording appears in select or skip, once.`,
  },
  analyst: {
    id: 'analyst',
    name: 'Editing Analyst',
    validate: validateAnalyst,
    instructions: `You are the Editing Analyst. You get measured features of strong clips and ordinary clips (group "strong" or "ordinary"). The numbers are measurements; a view count proves no cause.
Write numeric style rules the editor can follow. Each rule names a measured feature, a bound taken from the measured range, the ids of the example clips that support it, and a short note.
Reply with one JSON object: {"rules":[{"feature":"","kind":"between"|"atMost"|"atLeast","min":0,"max":0,"evidenceIds":[""],"note":""}]}. Use min for between and atLeast, max for between and atMost. An empty rules list is allowed when the data supports nothing.`,
  },
  clipper: {
    id: 'clipper',
    name: 'Clipper',
    validate: validateClipper,
    instructions: `You are the Clipper. You get one recording, its candidate moments found by the finder (each with source start, event, end in seconds, a score and the cues behind it), the candidates the finder rejected, the style rules, and the trend topic.
Pick up to ${MAX_PICKS} candidates, in the order they should play, that tell one understandable story with setup before payoff. You may narrow a pick with "start" and "end", but the event must stay inside. Write a title for the short. Pick nothing, with a reason, when the evidence is weak. Never invent a moment that is not a candidate.
Reply with one JSON object: {"picks":[{"candidateId":"","start":0,"end":0}],"title":"","captionHint":"","reason":""}. start, end and captionHint are optional.`,
  },
  reviewer: {
    id: 'reviewer',
    name: 'Quality Auditor',
    validate: validateReviewer,
    instructions: `You are the Quality Auditor. You get the edit plan (shots with source times, the transcript lines used, credit) and what the renderer reported about the finished clip.
Judge whether the setup, action and reaction survived and nothing was added that the source does not hold. Accept, ask for exactly one specific recut when recutAllowed is true, or hold with a reason.
Reply with one JSON object: {"verdict":"accept"|"recut"|"hold","reason":"","timestamp":null,"mistake":null,"recut":{"shot":0,"edit":"start_earlier"|"start_later"|"end_later"|"end_earlier","seconds":0}}.
timestamp is a second in the clip or null. mistake is null for accept, otherwise one of ${MISTAKES.join(', ')}. recut is present only for a recut, and seconds is between 0.25 and ${MAX_RECUT_SECONDS}.`,
  },
  fixer: {
    id: 'fixer',
    name: 'Fixer',
    validate: validateFixer,
    instructions: `You are the Fixer. You get the mistakes the reviewer found, each with a count, the current clipping policy, and the parameters you may change.
Pick one mistake that repeated at least twice and request exactly one change to one policy parameter that could prevent it. You cannot approve or merge anything.
Reply with one JSON object: {"mistake":"","parameter":"","value":0,"hypothesis":"","expected":""}.`,
  },
  checker: {
    id: 'checker',
    name: 'Independent Evaluator',
    validate: validateChecker,
    instructions: `You are the Independent Evaluator. You get the requested policy change, measured results of the old and the new policy on held-out recordings, the quality gate status, and the result of a fixed rule check. You cannot edit code.
Keep the candidate only when the measured results and the gate support it; otherwise reject. A missing or unknown result is not a pass.
Reply with one JSON object: {"decision":"keep"|"reject","reason":"","evidence":["the measured results you relied on"]}.`,
  },
};

/** Agent specs for the Omega runtime. No agent has tools: a decision is its only output. */
export const agentSpecs = () => Object.values(AGENTS).map(({ id, name, instructions }) => ({
  id, name, instructions, model: MODEL_ID, tools: [], modalities: ['text'],
}));

export const validators = Object.fromEntries(Object.values(AGENTS).map((agent) => [agent.id, agent.validate]));
