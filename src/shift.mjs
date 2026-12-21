#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep, outputStep, toolStep,
} from '@future-agi/omega-core';
import { STORY_TYPES, agentSpecs, validators } from './agents.mjs';
import { findMoments } from './find.mjs';
import { Journal, acquireLock, readJournal, readJson } from './journal.mjs';
import { loadManifest } from './manifest.mjs';
import { ModelBudget, createClaudeCliProvider } from './model.mjs';
import { DEFAULT_POLICY } from './policy.mjs';
import { writeReport } from './report.mjs';
import { collectMistakes, createStageTools, sha256File } from './stages.mjs';
import { RunStore } from './store.mjs';
import { normalizeTranscript } from './transcript.mjs';
import { inspectClip } from './watch.mjs';

// One night, no one present:
//   node src/shift.mjs --config shift.json --run runs/<id> [--resume]

const SCOUT = [['tool', 'scout_prep'], ['agent', 'scout'], ['tool', 'scout_apply']];
const ANALYST = [['tool', 'analyst_prep'], ['agent', 'analyst'], ['tool', 'analyst_apply']];
const CLIPPER = [['tool', 'clipper_prep'], ['agent', 'clipper'], ['tool', 'clipper_apply']];
const FIXER = [['tool', 'fixer_prep'], ['agent', 'fixer'], ['tool', 'fixer_apply']];
const CHECKER = [['tool', 'checker_prep'], ['agent', 'checker'], ['tool', 'checker_apply']];
const REPORT = [['tool', 'report_write']];
const REVIEW = [['tool', 'reviewer_prep'], ['agent', 'reviewer'], ['tool', 'reviewer_apply']];

/** The next unit of work for a case, from its saved status. Null when the case has ended. */
export function nextUnit(c) {
  const round = c.recutDone ? 2 : 1;
  switch (c.status) {
    case 'queued': return { name: `find:${c.id}`, steps: [['tool', 'find_moments']] };
    // One unit, so one model call and one checkpoint, per transcript part.
    case 'found': return { name: `clip:${c.id}:${(c.partsDone ?? 0) + 1}`, steps: CLIPPER };
    case 'choosing': return { name: `clip:${c.id}:final`, steps: CLIPPER };
    case 'planned': return { name: `render:${c.id}:1`, steps: [['tool', 'editor_render']] };
    case 'recut_requested': return { name: `render:${c.id}:2`, steps: [['tool', 'editor_render']] };
    case 'rendered': return { name: `review:${c.id}:${round}`, steps: REVIEW };
    case 'accepted': return { name: `publish:${c.id}`, steps: [['tool', 'publisher_publish']] };
    default: return null;
  }
}

const readList = (file) => (file ? readJson(file, []) : []);

/** The finder on real files. The renderer is imported only when a clip is rendered. */
const makeFind = (transcribe) => async (recording, policy) => {
  const { readSignals } = await import('./signals.mjs');
  const { duration, windows } = await readSignals(recording.file, { windowSeconds: policy.windowSeconds });
  const transcript = await transcribe(recording);
  return { duration, transcript, ...findMoments({ id: recording.id, duration, windows, transcript }, policy) };
};

function runProgram(command, args, { cwd, input = '', timeoutMs = 900_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}

/**
 * Ask Tirion (headless, never auto-approving) for the one change, in an isolated
 * workspace. A change is committed there only if it touches exactly src/policy.mjs.
 */
export function makeTirionRepair({ workspace, command = 'tirion', timeoutMs }) {
  const git = (args) => runProgram('git', args, { cwd: workspace });
  return async ({ request }) => {
    const prompt = [
      `Change exactly one value in src/policy.mjs: set ${request.parameter} to ${request.value}.`,
      `Mistake it should prevent: ${request.mistake}. Hypothesis: ${request.hypothesis}. Expected effect: ${request.expected}.`,
      'Edit no other file. Keep every bound and validation in the file.',
    ].join('\n');
    const args = ['--mode', 'build', '--prompt', '-', '--format', 'result-json', '--prompt-permission-mode', 'fail-on-ask'];
    const tirion = await runProgram(command, args, { cwd: workspace, input: prompt, timeoutMs });
    if (tirion.code !== 0) throw new Error(`tirion exited with ${tirion.code}`);
    let result;
    try {
      result = JSON.parse(tirion.stdout);
    } catch {
      throw new Error('tirion did not return result-json');
    }
    const outcome = result.outcome ?? result.status;
    if (outcome !== 'completed') throw new Error(`tirion outcome was ${outcome ?? 'missing'}`);

    const changedFiles = (await git(['status', '--porcelain'])).stdout.split('\n').filter(Boolean).map((line) => line.slice(3));
    const diff = (await git(['diff'])).stdout;
    if (changedFiles.length !== 1 || changedFiles[0] !== 'src/policy.mjs') return { changedFiles, diff };
    await git(['add', '--', 'src/policy.mjs']);
    await git(['-c', 'user.name=cutproof-fixer', '-c', 'user.email=fixer@cutproof.invalid', 'commit', '-m', `policy: ${request.parameter}=${request.value}`]);
    const revision = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    const module = await import(`${pathToFileURL(path.join(workspace, 'src/policy.mjs')).href}?rev=${revision}`);
    return { changedFiles, diff, revision, candidatePolicy: module.DEFAULT_POLICY };
  };
}

/** Real adapters for the stage functions, built from the config. Tests replace any of them. */
function defaultDeps(config) {
  const transcribe = async (recording) => normalizeTranscript(config.transcripts ? readJson(path.join(config.transcripts, `${recording.id}.json`), []) : []);
  return {
    loadQueue: () => loadManifest(config.manifest, config.mediaRoot),
    transcribe,
    find: makeFind(transcribe),
    render: async (plan, options) => (await import('./render.mjs')).renderHighlight(plan, options),
    inspect: inspectClip,
    trends: async () => readList(config.trends),
    examples: async () => readList(config.examples),
    approvals: async () => readList(config.approvals),
    gate: async () => (config.gateFile ? readJson(config.gateFile, { status: 'missing' }) : { status: 'missing' }),
    hashFile: sha256File,
    publish: undefined,
    repair: config.repair?.workspace ? makeTirionRepair(config.repair) : undefined,
    evaluate: config.evaluator
      ? async (input) => (await import(pathToFileURL(config.evaluator).href)).evaluate(input)
      : undefined,
  };
}

/** Check "music": story type to a list of {file, creditLine}, each file relative to the media root and inside it. */
function readMusic(music, fail) {
  if (music == null) return null;
  if (typeof music !== 'object' || Array.isArray(music)) fail('"music" must be an object from story type to a list of {file, creditLine}');
  const isText = (value) => typeof value === 'string' && value.trim() !== '';
  return Object.fromEntries(Object.entries(music).map(([type, entries]) => {
    if (!STORY_TYPES.includes(type)) fail(`"music" has an unknown story type "${type}"; use ${STORY_TYPES.join(', ')}`);
    if (!Array.isArray(entries) || entries.length === 0) fail(`"music.${type}" must be a non-empty list`);
    return [type, entries.map((entry, i) => {
      const name = `music.${type}[${i}]`;
      for (const field of ['file', 'creditLine']) if (!isText(entry?.[field])) fail(`"${name}.${field}" must be a non-empty string`);
      const { file, creditLine } = entry;
      if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(file)) fail(`"${name}.file" must be a local relative path, not a URL or drive path: "${file}"`);
      if (/^[/\\]/.test(file)) fail(`"${name}.file" must be relative to the media root, not an absolute path: "${file}"`);
      if (file.split(/[/\\]/).includes('..')) fail(`"${name}.file" must not contain "..": "${file}"`);
      return { file, creditLine };
    })];
  }));
}

export function loadConfig(file) {
  const base = path.dirname(path.resolve(file));
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const fail = (message) => { throw new Error(`${file}: ${message}`); };
  if (typeof raw.manifest !== 'string') fail('"manifest" (the recordings JSONL) is required');
  if (!Number.isInteger(raw.maxModelCalls) || raw.maxModelCalls < 0) fail('"maxModelCalls" must be a non-negative integer');
  const maxClips = raw.maxClipsPerRecording ?? 1;
  if (!Number.isInteger(maxClips) || maxClips < 1 || maxClips > 10) fail('"maxClipsPerRecording" must be an integer from 1 to 10');
  if (raw.stopAt != null && Number.isNaN(Date.parse(raw.stopAt))) fail('"stopAt" must be an ISO time');
  if (raw.heldOut != null && !Array.isArray(raw.heldOut)) fail('"heldOut" must be a list of recording ids');
  const abs = (p) => (p == null ? null : path.resolve(base, p));
  return {
    manifest: abs(raw.manifest),
    mediaRoot: raw.mediaRoot ? abs(raw.mediaRoot) : path.resolve('.local/media'),
    transcripts: abs(raw.transcripts),
    trends: abs(raw.trends),
    examples: abs(raw.examples),
    approvals: abs(raw.approvals),
    gateFile: abs(raw.gateFile),
    evaluator: abs(raw.evaluator),
    repair: raw.repair ? { ...raw.repair, workspace: abs(raw.repair.workspace) } : null,
    music: readMusic(raw.music, fail),
    heldOut: raw.heldOut ?? [],
    account: raw.account ?? null,
    visibility: raw.visibility ?? 'private',
    maxRecordings: raw.maxRecordings ?? null,
    maxClipsPerRecording: maxClips,
    maxModelCalls: raw.maxModelCalls,
    modelTimeoutMs: raw.modelTimeoutMs ?? 180_000,
    model: raw.model ?? null,
    stopAt: raw.stopAt ?? null,
  };
}

/**
 * Run the whole night. `deps` replaces any stage function (find, render, transcribe,
 * trends, publish, repair, evaluate, ...); `execute` replaces the claude process.
 */
export async function runShift({ config, runDir, resume = false, deps: injected = {}, execute, now = Date.now }) {
  const lock = acquireLock(runDir);
  let journal = null;
  try {
    const store = new RunStore(runDir);
    const prior = store.state();
    if (prior && !resume) throw new Error(`${runDir} already holds run ${prior.runId}; pass --resume to continue it`);
    if (!prior && resume) throw new Error(`nothing to resume in ${runDir}`);
    if (prior?.status === 'finished') return { runId: prior.runId, endReason: prior.endReason, alreadyFinished: true };

    const runId = prior?.runId ?? `${new Date(now()).toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`;
    const startedAt = prior?.startedAt ?? new Date(now()).toISOString();
    if (!prior) store.saveState({ runId, startedAt, status: 'running' });
    journal = new Journal({ file: store.path('journal.jsonl'), runId, now: () => new Date(now()) });
    journal.record({ stage: 'shift', decision: prior ? 'resumed' : 'started', receipt: { stopAt: config.stopAt, maxModelCalls: config.maxModelCalls } });

    const deps = { ...defaultDeps(config), ...injected };
    const budget = new ModelBudget(store.path('model-budget.json'), config.maxModelCalls);
    const provider = deps.provider ?? createClaudeCliProvider({
      budget,
      validators,
      execute,
      timeoutMs: config.modelTimeoutMs,
      model: config.model,
      cacheDir: store.path('cache'),
      onCall: (e) => journal.record({
        caseId: e.caseId, stage: 'model', agent: e.agentId, decision: e.outcome, inputDigest: e.inputDigest, attempt: e.attempt, elapsedMs: e.elapsedMs,
        receipt: { unit: e.unit, outputDigest: e.outputDigest ?? null, callsUsed: e.callsUsed ?? budget.used, reason: e.reason ?? null },
      }),
    });

    const queue = await deps.loadQueue();
    const heldOutIds = new Set(config.heldOut);
    const recordings = new Map(queue.filter((r) => !heldOutIds.has(r.id)).map((r) => [r.id, r]));
    const heldOut = queue.filter((r) => heldOutIds.has(r.id));
    const stopMs = config.stopAt ? Date.parse(config.stopAt) : null;
    const stopped = () => stopMs !== null && now() >= stopMs;
    const progress = { endReason: 'queue empty' };

    const ctx = {
      runId, store, journal, config, deps, recordings, heldOut, policy: DEFAULT_POLICY,
      writeReport: () => writeReport({
        store, journalFile: journal.file, runId, startedAt, endedAt: new Date(now()).toISOString(), endReason: progress.endReason, budget, torn: readJournal(journal.file).torn,
      }),
    };
    const specs = agentSpecs();
    const runtime = new OmegaRuntime({
      providers: new ProviderRegistry().register(provider),
      tools: createStageTools(ctx).reduce((registry, t) => registry.register(t), new ToolRegistry({ validateInput: true })),
      autoTracing: false,
      modelRetry: false, // the provider owns retries and counts every call against the budget
    });

    /** One Omega workflow: its checkpoint is saved after every step, and a finished unit is never run again. */
    async function runUnit(name, steps, caseId = null) {
      const saved = store.unit(name);
      if (saved.status === 'done' || saved.status === 'failed') return saved;
      const workflow = defineWorkflow({
        name,
        steps: [
          inputStep('input'),
          ...steps.map(([kind, id]) => (kind === 'tool' ? toolStep(id, id) : agentStep(id, specs.find((s) => s.id === id)))),
          outputStep('output'),
        ],
      }).workflow;
      const options = { input: { unit: name, caseId }, sessionId: `${runId}-${name}`.replace(/[^A-Za-z0-9_-]/g, '-'), metadata: { unit: name, caseId } };
      const runner = new AgentWorkflowRunner({
        runtime,
        agents: specs,
        journal: false,
        onCheckpoint: (checkpoint) => {
          if (checkpoint.phase === 'after_superstep') store.saveUnit(name, { status: 'running', checkpoint });
        },
      });
      journal.record({ caseId, stage: 'unit', decision: saved.checkpoint ? 'resumed from checkpoint' : 'started', receipt: { unit: name, steps: steps.map(([, id]) => id) } });
      let result;
      try {
        result = saved.checkpoint ? await runner.resume(workflow, options, { checkpoint: saved.checkpoint }) : await runner.run(workflow, options);
      } catch (error) {
        result = { status: 'failed', error: error.message };
      }
      if (result.status === 'succeeded') {
        const done = { status: 'done', output: result.output };
        store.saveUnit(name, done);
        journal.record({ caseId, stage: 'unit', decision: 'done', receipt: { unit: name } });
        return done;
      }
      const error = result.error ?? result.steps?.find((s) => s.status === 'failed')?.error ?? `workflow ${result.status}`;
      const failed = { status: 'failed', error };
      store.saveUnit(name, failed);
      journal.record({ caseId, stage: 'unit', decision: `failed: ${error}`, receipt: { unit: name } });
      return failed;
    }

    async function processCase(id) {
      let last = null;
      for (;;) {
        const unit = nextUnit(store.getCase(id));
        if (!unit) return;
        if (unit.name === last) {
          store.saveCase(id, { status: 'failed', reason: `${unit.name} finished without moving the case on` });
          return;
        }
        last = unit.name;
        const result = await runUnit(unit.name, unit.steps, id);
        if (result.status === 'failed') {
          store.saveCase(id, { status: 'failed', reason: `${unit.name}: ${result.error}` });
          journal.record({ caseId: id, stage: 'shift', decision: `recording failed and skipped: ${result.error}` });
          return;
        }
      }
    }

    // 1 scout, 2 analyst
    const scout = recordings.size > 0 ? await runUnit('scout', SCOUT) : { status: 'done' };
    if (scout.status === 'failed') progress.endReason = `the scout failed: ${scout.error}`;
    const selected = store.state().selected ?? [];
    if ((await deps.examples()).length > 0 && selected.length > 0) await runUnit('analyst', ANALYST);
    else journal.record({ stage: 'analyst', decision: 'skipped: no measured examples supplied or nothing selected' });

    // 3 to 6, one clip at a time, until the queue is empty or the stop time arrives.
    // Further clips of a recording are cases of their own and follow it directly.
    const queued = [...selected];
    while (queued.length > 0) {
      if (stopped()) {
        progress.endReason = 'stop time reached';
        break;
      }
      const id = queued.shift();
      try {
        await processCase(id);
      } catch (error) {
        store.saveCase(id, { status: 'failed', reason: error.message });
        journal.record({ caseId: id, stage: 'shift', decision: `recording failed and skipped: ${error.message}` });
      }
      queued.unshift(...(store.getCase(id).extraClips ?? []));
    }

    // 7 fixer, 8 checker
    const repeated = collectMistakes(store).filter((m) => m.count >= 2);
    const skip = (stage, why) => journal.record({ stage, decision: `skipped: ${why}` });
    if (stopped()) skip('fixer', 'stop time reached');
    else if (!deps.repair) skip('fixer', 'no repair adapter is configured');
    else if (repeated.length === 0) skip('fixer', 'no mistake repeated at least twice');
    else {
      await runUnit('fixer', FIXER);
      if (!store.state().repair?.candidatePolicy) skip('checker', 'no candidate policy was produced');
      else if (!deps.evaluate || heldOut.length === 0) skip('checker', 'no evaluator or no held-out recordings are configured');
      else await runUnit('checker', CHECKER);
    }

    // 9 report
    if (budget.hold || budget.used >= budget.max) progress.endReason += `; model calls were held (${budget.hold?.reason ?? 'budget_spent'})`;
    await runUnit('report', REPORT);
    const endedAt = new Date(now()).toISOString();
    store.saveState({ ...store.state(), status: 'finished', endedAt, endReason: progress.endReason });
    journal.record({ stage: 'shift', decision: `finished: ${progress.endReason}` });
    return { runId, endReason: progress.endReason, report: store.path('report.md') };
  } finally {
    journal?.close();
    lock.release();
  }
}

export async function main(argv) {
  const args = { config: null, run: null, resume: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--config') args.config = argv[++i];
    else if (argv[i] === '--run') args.run = argv[++i];
    else if (argv[i] === '--resume') args.resume = true;
    else {
      process.stderr.write(`unknown argument ${argv[i]}\n`);
      args.config = null;
    }
  }
  if (!args.config || !args.run) {
    process.stderr.write('usage: node src/shift.mjs --config shift.json --run runs/<id> [--resume]\n');
    return 2;
  }
  try {
    const outcome = await runShift({ config: loadConfig(args.config), runDir: path.resolve(args.run), resume: args.resume });
    process.stdout.write(`run ${outcome.runId} ended: ${outcome.endReason}\n${outcome.report ? `report: ${outcome.report}\n` : ''}`);
    return 0;
  } catch (error) {
    process.stderr.write(`shift failed: ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
