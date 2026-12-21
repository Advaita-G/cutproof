import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LockHeldError, acquireLock, readJournal } from '../src/journal.mjs';
import { loadConfig, runShift } from '../src/shift.mjs';
import { sha256File } from '../src/stages.mjs';
import { RunStore } from '../src/store.mjs';
import { clipText, makeFakes, testConfig } from '../test-support/fakes.mjs';
import { clipReply, scriptedClaude } from '../test-support/scripted-claude.mjs';

const CHILD = fileURLToPath(new URL('../test-support/night-child.mjs', import.meta.url));
const temp = () => mkdtempSync(path.join(tmpdir(), 'cutproof-shift-'));
const sha = (planId) => createHash('sha256').update(clipText(planId)).digest('hex');
const approval = (id, over = {}) => ({ sha256: sha(`${id}-cut`), title: `Clip ${id}`, account: 'creator', visibility: 'private', ...over });
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const journalOf = (runDir) => readJournal(path.join(runDir, 'journal.jsonl'));
const statuses = (runDir) => Object.fromEntries(readJson(path.join(runDir, 'report.json')).cases.map((c) => [c.id, c.status]));

async function night({ over, fake = {}, claude = scriptedClaude(), deps = {}, runDir } = {}) {
  const dir = temp();
  const fakes = makeFakes({ dir, ...fake });
  const run = runDir ?? path.join(dir, 'run');
  const outcome = await runShift({ config: testConfig(over), runDir: run, deps: { ...fakes.deps, ...deps }, execute: claude });
  return { dir, runDir: run, fakes, claude, outcome };
}

describe('a full night with fakes', () => {
  it('runs every stage in order, with real model decisions, and posts only the approved clip', async () => {
    const { runDir, fakes, claude, outcome } = await night({ fake: { approvals: [approval('a')] } });
    assert.equal(outcome.endReason, 'queue empty');

    const stageOrder = ['scout', 'analyst', 'clipper', 'editor', 'reviewer', 'publisher', 'fixer', 'checker', 'report'];
    const { records } = journalOf(runDir);
    const first = (stage) => records.findIndex((r) => r.stage === stage);
    const last = (stage) => records.findLastIndex((r) => r.stage === stage);
    stageOrder.forEach((stage, i) => {
      assert.notEqual(first(stage), -1, `${stage} never logged`);
      if (i > 0) assert.ok(first(stage) > first(stageOrder[i - 1]), `${stage} started before ${stageOrder[i - 1]}`);
    });
    assert.ok(last('publisher') < first('fixer'));

    // One recording, step by step: find+clip, render, review, recut render, review again, publish.
    const collapse = (list) => list.filter((s, i) => s !== list[i - 1]);
    const seenForA = records.filter((r) => r.caseId === 'a' && stageOrder.includes(r.stage)).map((r) => r.stage);
    assert.deepEqual(collapse(seenForA), ['clipper', 'editor', 'reviewer', 'editor', 'reviewer', 'publisher']);

    // The six model agents each made a visible decision with input digest and receipt.
    for (const agent of ['scout', 'analyst', 'clipper', 'reviewer', 'fixer', 'checker']) {
      const rows = records.filter((r) => r.agent === agent && r.stage !== 'model');
      assert.ok(rows.length >= 2, `${agent} needs a prepared input and an applied decision`);
      assert.ok(rows.every((r) => r.inputDigest && r.receipt && r.decision && r.ts.endsWith('Z') && r.runId));
    }
    assert.deepEqual(claude.calls.map((c) => c.agent), [
      'scout', 'analyst', 'clipper', 'reviewer', 'reviewer', 'clipper', 'reviewer', 'reviewer', 'clipper', 'reviewer', 'fixer', 'checker',
    ]);

    // Model-free work ran through the injected stages only.
    const calls = fakes.calls();
    assert.deepEqual(calls.filter((c) => c.stage === 'find' && c.phase === 'finish').map((c) => c.id), ['a', 'b', 'c']);
    assert.equal(calls.filter((c) => c.stage === 'render' && c.phase === 'finish').length, 5);
    assert.deepEqual(fakes.publishCalls.map((c) => c.title), ['Clip a']);
    assert.equal(fakes.publishCalls[0].sha256, sha('a-cut'));
    assert.match(fakes.publishCalls[0].idempotencyKey, /^[0-9a-f]{16}$/);

    assert.deepEqual(statuses(runDir), { a: 'published', b: 'queued_for_creator', c: 'queued_for_creator' });
    const state = new RunStore(runDir).state();
    assert.equal(state.checker.verdict, 'recommend_keep');
    assert.equal(state.status, 'finished');
    assert.match(readFileSync(path.join(runDir, 'report.md'), 'utf8'), /Posted[\s\S]*Queued for the creator[\s\S]*For the developer/);
  });

  it('holds the held-out recordings back from the clipping queue', async () => {
    const { claude, fakes } = await night();
    assert.deepEqual(claude.calls[0].brief.recordings.map((r) => r.id), ['a', 'b', 'c']);
    assert.ok(!fakes.calls().some((c) => c.id === 'held-1'));
  });

  it('ends when the queue is empty and says so, with no waiting', async () => {
    const started = Date.now();
    const { runDir, outcome } = await night({ fake: { ids: ['a'] } });
    assert.equal(outcome.endReason, 'queue empty');
    assert.ok(Date.now() - started < 60_000);
    assert.equal(readJson(path.join(runDir, 'report.json')).endReason, 'queue empty');
  });

  it('stops at the stop time and leaves the rest unstarted', async () => {
    const { runDir, outcome } = await night({ over: { stopAt: '2020-01-01T00:00:00Z' } });
    assert.equal(outcome.endReason, 'stop time reached');
    assert.deepEqual(statuses(runDir), { a: 'queued', b: 'queued', c: 'queued' });
  });

  it('reports a recording with no highlight instead of inventing one', async () => {
    const { runDir, claude } = await night({ fake: { ids: ['a', 'b'], noHighlight: ['b'] } });
    assert.equal(statuses(runDir).b, 'no_highlight');
    assert.equal(claude.calls.filter((c) => c.agent === 'clipper').length, 1, 'no model call for a recording without candidates or speech');
  });

  it('shows the reviewer the contact sheet and the measured facts, and nobody else gets an image', async () => {
    const { claude, runDir } = await night({ fake: { ids: ['c'] } });
    const review = claude.calls.find((c) => c.agent === 'reviewer');
    assert.equal(review.images.length, 1);
    assert.match(review.images[0], /contact-sheet\.jpg$/);
    assert.equal(review.brief.facts.loudnessLufs, -14);
    assert.match(review.brief.plan.transcript, /^50-54 I bet I can land this\.$/);
    assert.ok(claude.calls.filter((c) => c.agent !== 'reviewer').every((c) => c.images.length === 0));
    assert.match(readFileSync(path.join(runDir, 'report.md'), 'utf8'), /contact sheet: work/);
  });

  it('holds a clip the reviewer finds boring', async () => {
    const claude = scriptedClaude({
      reviewer: () => ({
        verdict: 'hold', frames: 'a man sits still', captionsHideFaces: false, storySurvives: true, worthWatching: false, reason: 'nothing happens', timestamp: null, mistake: 'boring',
      }),
    });
    const { runDir, fakes } = await night({ fake: { ids: ['a'], approvals: [approval('a')] }, claude });
    assert.equal(statuses(runDir).a, 'held');
    assert.equal(fakes.publishCalls.length, 0);
  });
});

describe('clips from the words', () => {
  const LINE = /^([\d.]+)-[\d.]+ (.*)$/;
  /** 400 sentences, one every 5 s: too long for one transcript part. */
  const longFind = () => {
    const counter = { calls: 0 };
    const find = async () => {
      counter.calls += 1;
      const segments = Array.from({ length: 400 }, (_, i) => ({
        start: i * 5, end: i * 5 + 4, text: `Sentence number ${i} of the long story and then something else happened right after that in the game`,
      }));
      return { duration: 2000, transcript: { segments }, candidates: [], rejected: [], reason: 'no window stands out' };
    };
    return { counter, find };
  };
  const firstLineClip = (brief) => {
    const [, start, quote] = LINE.exec(brief.transcript.split('\n')[0]);
    const from = Number(start);
    return clipReply(`Part ${brief.part}`, [{ start: from, event: from + 5, end: from + 20, quote }], { turn: from + 5 });
  };
  const clipper = (brief) => (brief.proposals ? { choose: ['2.1'], reason: 'the stronger turn' } : { clips: [firstLineClip(brief)], reason: 'one story' });

  it('makes several clips from one recording as separate cases, without finding again', async () => {
    const counter = { calls: 0 };
    const find = async () => {
      counter.calls += 1;
      return {
        duration: 120,
        transcript: { segments: [{ start: 10, end: 14, text: 'You said you would never do this.', words: [] }, { start: 50, end: 54, text: 'I bet I can land this.' }] },
        candidates: [{ id: 'c-60000', start: 48, event: 60, end: 66, score: 3, cues: [] }],
        rejected: [],
        reason: 'found',
      };
    };
    const two = scriptedClaude({
      clipper: () => ({
        clips: [
          clipReply('Landing', [{ candidateId: 'c-60000' }]),
          clipReply('Never', [{ start: 9, event: 14, end: 25, quote: 'you would never do this' }]),
        ],
        reason: 'two stories',
      }),
    });
    const { runDir, claude } = await night({ over: { maxClipsPerRecording: 2 }, fake: { ids: ['c'] }, deps: { find }, claude: two });
    assert.equal(counter.calls, 1);
    assert.deepEqual(claude.calls.map((c) => c.agent), ['scout', 'analyst', 'clipper', 'reviewer', 'reviewer']);
    assert.deepEqual(statuses(runDir), { c: 'queued_for_creator', 'c~2': 'queued_for_creator' });
    assert.equal(new RunStore(runDir).getCase('c~2').plan.title, 'Never');
    const units = journalOf(runDir).records.filter((r) => r.stage === 'unit' && r.decision === 'done').map((r) => r.receipt.unit);
    assert.ok(units.includes('render:c:1') && units.includes('render:c~2:1'));
  });

  it('drops a clip whose quote was never said', async () => {
    const claude = scriptedClaude({
      clipper: () => ({ clips: [clipReply('Invented', [{ start: 48, event: 55, end: 66, quote: 'I can fly' }])], reason: 'looks good' }),
    });
    const { runDir, fakes } = await night({ fake: { ids: ['a'] }, claude });
    assert.equal(statuses(runDir).a, 'no_highlight');
    assert.ok(!fakes.calls().some((c) => c.stage === 'render'));
    assert.ok(journalOf(runDir).records.some((r) => /quote is not in the transcript/.test(r.decision ?? '')));
  });

  it('reads a long recording in parts, and a restart pays only for the part that was cut off', async () => {
    const dir = temp();
    const runDir = path.join(dir, 'run');
    const fakes = makeFakes({ dir, ids: ['a'] });
    const { counter, find } = longFind();
    const options = { config: testConfig(), runDir, deps: { ...fakes.deps, find } };

    // The first run gets stuck in its second clipper call.
    const before = scriptedClaude({ clipper });
    let stop;
    let reached;
    const stuck = new Promise((resolve) => { reached = resolve; });
    const abandoned = runShift({
      ...options,
      execute: (call) => {
        if (!call.prompt.includes('You are the Clipper') || !before.calls.some((c) => c.agent === 'clipper')) return before(call);
        return new Promise((_, reject) => { stop = () => reject(new Error('cut off')); reached(); });
      },
    });
    await stuck;
    unlinkSync(path.join(runDir, 'lock.json')); // as if its process had died

    const claude = scriptedClaude({ clipper });
    await runShift({ ...options, resume: true, execute: claude });
    const clipperBriefs = claude.calls.filter((c) => c.agent === 'clipper').map((c) => c.brief);
    assert.deepEqual(clipperBriefs.map((b) => b.part ?? 'final'), ['2 of 2', 'final'], 'part 1 was not asked again');
    assert.deepEqual(clipperBriefs[1].proposals.map((p) => p.id), ['1.1', '2.1']);
    assert.equal(counter.calls, 1);
    assert.equal(statuses(runDir).a, 'queued_for_creator');
    // scout, analyst, part 1, part 2 cut off, part 2 again, final, two reviews
    assert.equal(readJson(path.join(runDir, 'model-budget.json')).used, 8);

    stop();
    await abandoned;
  });

  it('takes maxClipsPerRecording from the config, 1 by default', () => {
    const file = path.join(temp(), 'shift.json');
    const load = (over) => {
      writeFileSync(file, JSON.stringify({ manifest: 'm.jsonl', maxModelCalls: 5, ...over }));
      return loadConfig(file).maxClipsPerRecording;
    };
    assert.equal(load({}), 1);
    assert.equal(load({ maxClipsPerRecording: 3 }), 3);
    assert.throws(() => load({ maxClipsPerRecording: 0 }), /maxClipsPerRecording/);
  });
});

describe('music', () => {
  const song = (name) => ({ file: `music/${name}.mp3`, creditLine: `${name} by Someone` });
  const challenge = [song('one'), song('two'), song('three')];
  const musicOf = (runDir, id) => new RunStore(runDir).getCase(id).plan.music;
  const plannedLine = (runDir, id) => journalOf(runDir).records.find((r) => r.caseId === id && /^plan /.test(r.decision ?? '')).decision;

  it('checks the config', () => {
    const file = path.join(temp(), 'shift.json');
    const load = (music) => {
      writeFileSync(file, JSON.stringify({ manifest: 'm.jsonl', maxModelCalls: 5, music }));
      return loadConfig(file).music;
    };
    assert.equal(load(undefined), null);
    assert.deepEqual(load({ challenge }), { challenge });
    const invalid = [
      [[song('one')], /must be an object/],
      [{ funny: challenge }, /unknown story type "funny"/],
      [{ tender: [] }, /"music\.tender" must be a non-empty list/],
      [{ tender: song('one') }, /"music\.tender" must be a non-empty list/],
      [{ tender: [null] }, /music\.tender\[0\]\.file" must be a non-empty string/],
      [{ tender: [{ ...song('one'), file: ' ' }] }, /file" must be a non-empty string/],
      [{ tender: [song('one'), { file: 'music/two.mp3' }] }, /music\.tender\[1\]\.creditLine" must be a non-empty string/],
      [{ tender: [{ ...song('one'), file: '/music/one.mp3' }] }, /not an absolute path/],
      [{ tender: [{ ...song('one'), file: 'music/../../one.mp3' }] }, /must not contain "\.\."/],
      [{ tender: [{ ...song('one'), file: 'https://example.test/one.mp3' }] }, /not a URL/],
    ];
    for (const [music, message] of invalid) assert.throws(() => load(music), message, JSON.stringify(music));
  });

  it('fits the story type, and is null when that type has none', async () => {
    const claude = scriptedClaude({
      clipper: ({ recording, candidates }) => ({
        clips: [clipReply('T', [{ candidateId: candidates[0].id }], { storyType: recording.id === 'a' ? 'tender' : 'strange' })], reason: 'r',
      }),
    });
    const { runDir } = await night({ over: { music: { challenge, tender: [song('soft')] } }, fake: { ids: ['a', 'b'] }, claude });
    assert.deepEqual(musicOf(runDir, 'a'), song('soft'));
    assert.match(plannedLine(runDir, 'a'), /music music\/soft\.mp3/);
    assert.equal(musicOf(runDir, 'b'), null);
    assert.match(plannedLine(runDir, 'b'), /no music/);
  });

  it('gives each case an unused entry while one is free, then repeats', async () => {
    const files = async (list) => {
      const { runDir } = await night({ over: { music: { challenge: list } } });
      return new Set(['a', 'b', 'c'].map((id) => musicOf(runDir, id).file)).size;
    };
    assert.equal(await files(challenge), 3);
    assert.equal(await files(challenge.slice(0, 2)), 2);
  });

  it('stays the same on a recut', async () => {
    const { runDir } = await night({ over: { music: { challenge } }, fake: { ids: ['a'] } });
    const { plan } = new RunStore(runDir).getCase('a');
    assert.ok(plan.recutOf, 'the clip was recut');
    const rendered = ['render-1-1', 'render-2-2'].map((round) => readJson(path.join(runDir, 'work', 'a', round, 'plan.json')).style.music);
    assert.ok(challenge.some((entry) => entry.file === plan.music.file));
    assert.deepEqual(rendered, [plan.music, plan.music]);
  });

  it('is chosen again exactly when a run stops between saving two clips and resumes', async () => {
    const over = { maxClipsPerRecording: 2, music: { challenge } };
    const claude = scriptedClaude({
      clipper: () => ({
        clips: [
          clipReply('Landing', [{ candidateId: 'c-60000' }]),
          clipReply('Never', [{ start: 9, event: 14, end: 25, quote: 'you would never do this' }]),
        ],
        reason: 'two stories',
      }),
    });
    const find = async () => ({
      duration: 120,
      transcript: { segments: [{ start: 10, end: 14, text: 'You said you would never do this.' }] },
      candidates: [{ id: 'c-60000', start: 48, event: 60, end: 66, score: 3, cues: [] }],
      rejected: [],
      reason: 'found',
    });
    const { runDir, fakes } = await night({ over, fake: { ids: ['c'] }, deps: { find }, claude });
    const before = ['c', 'c~2'].map((id) => musicOf(runDir, id));
    assert.notDeepEqual(before[0], before[1]);

    // Put the run back to where "c~2" was saved but "c" was not.
    const store = new RunStore(runDir);
    store.saveState({ ...store.state(), status: 'running' });
    store.saveCase('c', { status: 'found', plan: null, extraClips: null });
    unlinkSync(store.receiptFile('clip:c:1.clipper_apply'));
    store.saveUnit('clip:c:1', { status: 'new' });
    await runShift({ config: testConfig(over), runDir, resume: true, deps: { ...fakes.deps, find }, execute: claude });
    assert.deepEqual(['c', 'c~2'].map((id) => musicOf(runDir, id)), before);
  });
});

describe('failures', () => {
  it('logs a failing recording, skips it, and finishes the others', async () => {
    const { runDir, outcome } = await night({ fake: { failFind: ['b'] } });
    assert.equal(outcome.endReason, 'queue empty');
    assert.equal(statuses(runDir).b, 'failed');
    assert.notEqual(statuses(runDir).a, 'failed');
    assert.notEqual(statuses(runDir).c, 'failed');
    const { records } = journalOf(runDir);
    assert.ok(records.some((r) => r.caseId === 'b' && /^recording failed and skipped/.test(r.decision ?? '')));
    assert.ok(records.some((r) => r.caseId === 'b' && r.stage === 'clipper' && /^failed: cannot read b/.test(r.decision ?? '')), 'the failure itself is in the journal');
  });

  it('holds when the model budget is spent, keeps doing model-free work, and posts nothing', async () => {
    const { runDir, claude, fakes, outcome } = await night({ over: { maxModelCalls: 3 }, fake: { approvals: [approval('a')] } });
    assert.equal(claude.calls.length, 3, 'no model process starts after the budget is spent');
    assert.match(outcome.endReason, /model calls were held \(budget_spent\)/);
    assert.deepEqual(statuses(runDir), { a: 'held', b: 'held', c: 'held' });
    assert.equal(fakes.publishCalls.length, 0);
    const { records } = journalOf(runDir);
    assert.ok(records.some((r) => r.stage === 'model' && r.decision === 'hold'));
    assert.ok(records.some((r) => r.stage === 'reviewer' && /^hold: budget_spent/.test(r.decision)));
    assert.equal(fakes.calls().filter((c) => c.stage === 'render' && c.phase === 'finish').length, 1, 'rendering is model-free and still ran for the one planned clip');
    assert.equal(readJson(path.join(runDir, 'model-budget.json')).used, 3);
    assert.ok(existsSync(path.join(runDir, 'report.md')));
  });

  it('writes a report even when the first model call is already refused', async () => {
    const { runDir, claude, outcome } = await night({ over: { maxModelCalls: 0 } });
    assert.equal(claude.calls.length, 0);
    assert.match(outcome.endReason, /held/);
    assert.deepEqual(readJson(path.join(runDir, 'report.json')).cases, []);
  });

  it('holds on the plan limit', async () => {
    const claude = async () => ({ code: 1, stdout: '', stderr: 'Claude usage limit reached', timedOut: false });
    const { runDir, outcome } = await night({ claude });
    assert.match(outcome.endReason, /plan_limit/);
    assert.equal(readJson(path.join(runDir, 'model-budget.json')).hold.reason, 'plan_limit');
  });
});

describe('publishing', () => {
  it('queues an unapproved clip and a changed clip, and never posts them', async () => {
    const changed = new Set();
    const { runDir, fakes } = await night({
      fake: { approvals: [approval('a'), approval('c', { visibility: 'public' })] },
      deps: {
        // The file for a is altered after the reviewer saw it: its hash differs when publishing checks again.
        hashFile: async (file) => {
          const hash = await sha256File(file);
          if (file.includes(`${path.sep}work${path.sep}a${path.sep}`) && changed.has(file)) return 'f'.repeat(64);
          changed.add(file);
          return hash;
        },
      },
    });
    assert.equal(fakes.publishCalls.length, 0);
    assert.deepEqual(statuses(runDir), { a: 'queued_for_creator', b: 'queued_for_creator', c: 'queued_for_creator' });
    const reason = (id) => readJson(path.join(runDir, 'queue', `${id}.json`)).reason;
    assert.match(reason('a'), /file changed after it was reviewed/);
    assert.match(reason('b'), /no saved approval for this file hash/);
    assert.match(reason('c'), /does not match visibility/);
    for (const id of ['a', 'b', 'c']) assert.equal(readJson(path.join(runDir, 'queue', `${id}.json`)).clip.sha256.length, 64);
  });

  it('holds an unverifiable platform reply for a person and does not retry it', async () => {
    let attempts = 0;
    const { runDir } = await night({
      fake: { ids: ['a'], approvals: [approval('a')] },
      deps: { publish: async () => { attempts += 1; return { status: 'published', remoteId: 'x', visibility: 'public' }; } },
    });
    assert.equal(attempts, 1);
    assert.equal(statuses(runDir).a, 'unknown_delivery');
    assert.match(readJson(path.join(runDir, 'queue', 'a.json')).reason, /could not verify/);
  });

  it('with no publishing adapter, an approved clip is queued, not claimed as posted', async () => {
    const { runDir } = await night({ fake: { ids: ['a'], approvals: [approval('a')] }, deps: { publish: undefined } });
    assert.equal(statuses(runDir).a, 'queued_for_creator');
  });
});

describe('one writer per run', () => {
  it('refuses a second runner while the first holds the lock', async () => {
    const dir = temp();
    const runDir = path.join(dir, 'run');
    const first = acquireLock(runDir);
    const fakes = makeFakes({ dir });
    await assert.rejects(runShift({ config: testConfig(), runDir, deps: fakes.deps, execute: scriptedClaude() }), LockHeldError);
    assert.deepEqual(fakes.calls(), []);
    first.release();
  });

  it('refuses to start over an existing run unless asked to resume', async () => {
    const { runDir, fakes } = await night({ fake: { ids: ['a'] } });
    await assert.rejects(runShift({ config: testConfig(), runDir, deps: fakes.deps, execute: scriptedClaude() }), /--resume/);
    const again = await runShift({ config: testConfig(), runDir, resume: true, deps: fakes.deps, execute: scriptedClaude() });
    assert.equal(again.alreadyFinished, true);
  });
});

describe('SIGKILL and resume', () => {
  const start = (...args) => {
    const child = spawn(process.execPath, [CHILD, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (c) => { output += c; });
    child.stderr.on('data', (c) => { output += c; });
    const done = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal, output })));
    return { child, done };
  };
  const waitFor = async (check, ms = 90_000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out waiting for the child process');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const finishedSteps = (runDir) => {
    const dir = path.join(runDir, 'receipts');
    return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(dir, f))).filter((r) => r.done).map((r) => [r.key, r.attempts]));
  };

  it('resumes the same job at the next unfinished step without repeating finished work', async () => {
    const dir = temp();
    const runDir = path.join(dir, 'run');
    const marker = path.join(dir, 'hang.marker');

    const first = start(dir, runDir, 'b');
    await waitFor(() => existsSync(marker)); // the render of recording b has started and is stuck
    const before = finishedSteps(runDir);
    const countsBefore = new RunStore(runDir).completedByStage();
    first.child.kill('SIGKILL');
    const killed = await first.done;
    assert.equal(killed.signal, 'SIGKILL', killed.output);
    assert.ok(Object.keys(before).length > 0);
    assert.ok(!Object.keys(before).some((k) => k.startsWith('render:b:1')), 'the killed stage had not finished');
    appendFileSync(path.join(runDir, 'journal.jsonl'), '{"ts":"2026-12-21T0'); // the kill also tore a journal line

    const second = start(dir, runDir, 'b', '--resume');
    const resumed = await second.done;
    assert.equal(resumed.code, 0, resumed.output);

    // Completed counts never went down, and nothing that had finished ran again.
    const after = finishedSteps(runDir);
    for (const [key, attempts] of Object.entries(before)) assert.equal(after[key], attempts, `${key} was repeated`);
    const countsAfter = new RunStore(runDir).completedByStage();
    for (const [stage, count] of Object.entries(countsBefore)) assert.ok(countsAfter[stage] >= count, `${stage} count fell`);

    const calls = readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const finishes = calls.filter((c) => c.phase === 'finish').map((c) => `${c.stage}:${c.id}:${c.detail}`);
    assert.equal(new Set(finishes).size, finishes.length, 'a finished stage function ran twice');
    assert.equal(calls.filter((c) => c.stage === 'find' && c.phase === 'start').length, 3, 'discovery was not repeated');

    // Same job: the interrupted unit continued from its checkpoint; the model was not paid for twice.
    const { records, torn } = journalOf(runDir);
    assert.equal(torn, 1);
    assert.ok(records.some((r) => r.stage === 'shift' && r.decision === 'resumed'));
    assert.ok(records.some((r) => r.stage === 'unit' && r.decision === 'resumed from checkpoint' && r.receipt.unit === 'render:b:1'));
    assert.equal(readJson(path.join(runDir, 'model-budget.json')).used, 12);
    assert.deepEqual(statuses(runDir), { a: 'queued_for_creator', b: 'queued_for_creator', c: 'queued_for_creator' });
    assert.equal(readJson(path.join(runDir, 'report.json')).journalTornLines, 1);
  });
});
