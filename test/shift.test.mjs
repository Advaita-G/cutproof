import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LockHeldError, acquireLock, readJournal } from '../src/journal.mjs';
import { runShift } from '../src/shift.mjs';
import { sha256File } from '../src/stages.mjs';
import { RunStore } from '../src/store.mjs';
import { clipText, makeFakes, testConfig } from '../test-support/fakes.mjs';
import { scriptedClaude } from '../test-support/scripted-claude.mjs';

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
    assert.equal(claude.calls.filter((c) => c.agent === 'clipper').length, 1, 'no model call for a recording without candidates');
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
