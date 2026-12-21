import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AGENTS, TUNABLE, agentSpecs, isHold, validators, withParameter } from '../src/agents.mjs';
import { DEFAULT_POLICY } from '../src/policy.mjs';
import { applyRecut, judgeEvaluation } from '../src/stages.mjs';
import { clipReply } from '../test-support/scripted-claude.mjs';

describe('agent specs', () => {
  it('has the six deciding agents, all on claude-cli with no tools', () => {
    const specs = agentSpecs();
    assert.deepEqual(specs.map((s) => s.id), ['scout', 'analyst', 'clipper', 'reviewer', 'fixer', 'checker']);
    for (const spec of specs) {
      assert.equal(spec.model, 'claude-cli');
      assert.deepEqual(spec.tools, []);
      assert.ok(spec.instructions.length > 50);
      assert.equal(typeof validators[spec.id], 'function');
    }
    assert.equal(isHold({ hold: 'budget_spent' }), true);
    assert.equal(isHold({ picks: [] }), false);
  });
});

describe('scout validator', () => {
  const brief = { recordings: [{ id: 'a' }, { id: 'b' }], trends: [{ topic: 'landing' }], maxRecordings: 1 };
  const ok = { trendSignal: 'found', select: [{ recordingId: 'a', topic: 'landing', reason: 'fits' }], skip: [{ recordingId: 'b', reason: 'over limit' }] };

  it('accepts a complete choice', () => assert.deepEqual(AGENTS.scout.validate(ok, brief), []));
  it('rejects an invented trend, an unknown recording and a forgotten one', () => {
    assert.notEqual(AGENTS.scout.validate({ ...ok, select: [{ ...ok.select[0], topic: 'made up' }] }, brief).length, 0);
    assert.notEqual(AGENTS.scout.validate({ ...ok, select: [{ ...ok.select[0], recordingId: 'z' }] }, brief).length, 0);
    assert.notEqual(AGENTS.scout.validate({ ...ok, skip: [] }, brief).length, 0);
  });
});

describe('analyst validator', () => {
  const brief = { examples: [{ id: 's1', group: 'strong', features: { length: 20 } }, { id: 'o1', group: 'ordinary', features: { length: 40 } }] };
  it('needs bounds from the measured range and real evidence ids', () => {
    const rule = { feature: 'length', kind: 'between', min: 20, max: 30, evidenceIds: ['s1'], note: 'shorter won' };
    assert.deepEqual(AGENTS.analyst.validate({ rules: [rule] }, brief), []);
    assert.notEqual(AGENTS.analyst.validate({ rules: [{ ...rule, max: 90 }] }, brief).length, 0);
    assert.notEqual(AGENTS.analyst.validate({ rules: [{ ...rule, evidenceIds: ['nope'] }] }, brief).length, 0);
    assert.notEqual(AGENTS.analyst.validate({ rules: [{ ...rule, feature: 'unmeasured' }] }, brief).length, 0);
  });
});

describe('clipper validator', () => {
  const brief = { candidates: [{ id: 'a-1', start: 10, event: 20, end: 30 }], maxClips: 1 };
  const spoken = { start: 40, event: 50, end: 60, quote: 'I can land this' };
  const problems = (over, picks = [{ candidateId: 'a-1' }]) => AGENTS.clipper.validate({ clips: [clipReply('T', picks, over)], reason: 'r' }, brief);

  it('takes finder candidates and spoken moments', () => {
    assert.deepEqual(problems({}), []);
    assert.deepEqual(problems({}, [spoken]), []);
    assert.notEqual(problems({}, [{ candidateId: 'x' }]).length, 0);
    assert.notEqual(problems({}, [{ ...spoken, quote: '' }]).length, 0);
    assert.notEqual(problems({}, [{ ...spoken, event: 70 }]).length, 0);
    assert.notEqual(problems({}, []).length, 0);
  });
  it('limits story types, tones, emphasis words, labels and clips', () => {
    const word = { word: 'land', tone: 'win' };
    const label = { text: 'stares', start: 41, end: 42 };
    assert.deepEqual(problems({ emphasis: [word, word, word, word], labels: [label, label] }), []);
    assert.notEqual(problems({ emphasis: [word, word, word, word, word] }).length, 0);
    assert.notEqual(problems({ emphasis: [{ ...word, tone: 'loud' }] }).length, 0);
    assert.notEqual(problems({ labels: [label, label, label] }).length, 0);
    assert.notEqual(problems({ storyType: 'funny' }).length, 0);
    assert.notEqual(problems({ turn: null }).length, 0);
    const clip = clipReply('T', [spoken]);
    assert.notEqual(AGENTS.clipper.validate({ clips: [clip, clip], reason: 'r' }, brief).length, 0);
  });
  it('is told to start before the action, not on the reaction line', () => {
    assert.match(AGENTS.clipper.instructions, /must start 2 to 4 seconds before that line/);
    assert.match(AGENTS.clipper.instructions, /event is when the action happens, not when it is described/);
  });
  it('allows no clip when it says why', () => {
    assert.deepEqual(AGENTS.clipper.validate({ clips: [], reason: 'weak evidence' }, brief), []);
    assert.notEqual(AGENTS.clipper.validate({ clips: [] }, brief).length, 0);
  });
  it('chooses only among the proposals in the final round', () => {
    const final = { proposals: [{ id: '1.1' }, { id: '2.1' }], maxClips: 1 };
    assert.deepEqual(AGENTS.clipper.validate({ choose: ['2.1'], reason: 'r' }, final), []);
    assert.deepEqual(AGENTS.clipper.validate({ choose: [], reason: 'r' }, final), []);
    assert.notEqual(AGENTS.clipper.validate({ choose: ['3.1'], reason: 'r' }, final).length, 0);
    assert.notEqual(AGENTS.clipper.validate({ choose: ['1.1', '2.1'], reason: 'r' }, final).length, 0);
  });
});

describe('reviewer validator', () => {
  const brief = { plan: { shots: [{}] }, recutAllowed: true };
  const looked = { frames: 'two faces, then a stare', captionsHideFaces: false, storySurvives: true, worthWatching: true };
  const recut = { ...looked, verdict: 'recut', reason: 'late', timestamp: 1, mistake: 'late_start', recut: { shot: 0, edit: 'start_earlier', seconds: 2 } };
  it('allows exactly one specific recut, only once', () => {
    assert.deepEqual(AGENTS.reviewer.validate(recut, brief), []);
    assert.notEqual(AGENTS.reviewer.validate(recut, { ...brief, recutAllowed: false }).length, 0);
    assert.notEqual(AGENTS.reviewer.validate({ ...recut, recut: { ...recut.recut, seconds: 60 } }, brief).length, 0);
    assert.notEqual(AGENTS.reviewer.validate({ ...recut, recut: { ...recut.recut, shot: 3 } }, brief).length, 0);
  });
  it('needs a named mistake for anything but accept', () => {
    assert.deepEqual(AGENTS.reviewer.validate({ ...looked, verdict: 'accept', reason: 'good', timestamp: null, mistake: null }, brief), []);
    assert.notEqual(AGENTS.reviewer.validate({ ...looked, verdict: 'hold', reason: 'bad', timestamp: null, mistake: null }, brief).length, 0);
  });
  it('cannot accept hidden faces, a lost story, a boring clip or frames it did not describe', () => {
    const accept = { ...looked, verdict: 'accept', reason: 'good', timestamp: null, mistake: null };
    for (const bad of [{ captionsHideFaces: true }, { storySurvives: false }, { worthWatching: false }, { frames: '' }, { worthWatching: undefined }]) {
      assert.notEqual(AGENTS.reviewer.validate({ ...accept, ...bad }, brief).length, 0, JSON.stringify(bad));
    }
    assert.notEqual(AGENTS.reviewer.validate({ ...recut, worthWatching: false }, brief).length, 0, 'a recut does not fix boring');
    assert.deepEqual(AGENTS.reviewer.validate({ ...accept, verdict: 'hold', mistake: 'boring', worthWatching: false }, brief), []);
  });
});

describe('fixer validator', () => {
  const brief = { mistakes: [{ kind: 'late_start', count: 2, caseIds: ['a', 'b'] }, { kind: 'audio', count: 1, caseIds: ['c'] }], policy: DEFAULT_POLICY, allowedParameters: TUNABLE };
  const request = { mistake: 'late_start', parameter: 'lookbackSeconds', value: 14, hypothesis: 'more lookback', expected: 'fewer late starts' };
  it('takes one repeated mistake and one valid parameter value', () => {
    assert.deepEqual(AGENTS.fixer.validate(request, brief), []);
    assert.notEqual(AGENTS.fixer.validate({ ...request, mistake: 'audio' }, brief).length, 0, 'a single occurrence is not a pattern');
    assert.notEqual(AGENTS.fixer.validate({ ...request, parameter: 'windowSeconds' }, brief).length, 0);
    assert.notEqual(AGENTS.fixer.validate({ ...request, value: 500 }, brief).length, 0, 'out of the policy bounds');
    assert.deepEqual(AGENTS.fixer.validate({ ...request, parameter: 'weights.speech', value: 1.5 }, brief), []);
  });
  it('withParameter changes one value and nothing else', () => {
    const next = withParameter(DEFAULT_POLICY, 'weights.speech', 2);
    assert.equal(next.weights.speech, 2);
    assert.equal(next.weights.loudness, DEFAULT_POLICY.weights.loudness);
    assert.equal(DEFAULT_POLICY.weights.speech, 1);
  });
});

describe('recut and rule check', () => {
  const shots = [{ sourceId: 'a', start: 10, event: 20, end: 30 }];
  it('moves one boundary and keeps the event inside', () => {
    assert.equal(applyRecut(shots, { shot: 0, edit: 'start_earlier', seconds: 4 }, 100)[0].start, 6);
    assert.equal(applyRecut(shots, { shot: 0, edit: 'start_earlier', seconds: 40 }, 100)[0].start, 0);
    assert.equal(applyRecut(shots, { shot: 0, edit: 'start_later', seconds: 40 }, 100)[0].start, 20);
    assert.equal(applyRecut(shots, { shot: 0, edit: 'end_later', seconds: 90 }, 100)[0].end, 100);
    assert.equal(applyRecut(shots, { shot: 0, edit: 'end_earlier', seconds: 90 }, 100)[0].end, 20.5);
    assert.equal(shots[0].start, 10, 'the original plan is not changed');
  });

  const base = { completeStoryIds: ['h1'], recall: 0.5, falsePositives: 1, duplicates: 0, safetyFailures: 0 };
  const better = { ...base, completeStoryIds: ['h1', 'h2'] };
  const gate = { status: 'passed', revision: 'r1' };
  it('passes only with one more story, nothing worse and a passed gate on the same revision', () => {
    assert.equal(judgeEvaluation(base, better, gate, 'r1').passes, true);
    assert.equal(judgeEvaluation(base, base, gate, 'r1').passes, false, 'no additional story');
    assert.equal(judgeEvaluation(base, { ...better, completeStoryIds: ['h2', 'h3'] }, gate, 'r1').passes, false, 'lost h1');
    assert.equal(judgeEvaluation(base, { ...better, falsePositives: 2 }, gate, 'r1').passes, false);
    assert.equal(judgeEvaluation(base, { ...better, recall: null }, gate, 'r1').passes, false, 'unknown recall is not a pass');
    assert.equal(judgeEvaluation(base, better, { status: 'failed', revision: 'r1' }, 'r1').passes, false);
    assert.equal(judgeEvaluation(base, better, undefined, 'r1').passes, false, 'a missing gate holds');
    assert.equal(judgeEvaluation(base, better, gate, 'r2').passes, false, 'a stale gate holds');
  });
});
