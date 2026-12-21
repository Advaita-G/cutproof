import { createHash } from 'node:crypto';
import { createReadStream, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { defineTool } from '@future-agi/omega-core';
import { TUNABLE, isHold } from './agents.mjs';
import { MIN_SECONDS_AFTER_EVENT, groundClips, lengthProblem, withoutOverlaps } from './clips.mjs';
import { digest, readJson, writeFileAtomic, writeJsonAtomic } from './journal.mjs';
import { toRenderPlan } from './plan.mjs';
import { DEFAULT_POLICY, validatePolicy } from './policy.mjs';
import { chunkTranscript, compactTranscript, normalizeTranscript, segmentsIn } from './transcript.mjs';

const MAX_PLAN_SECONDS = 120;

export const RULE_TEXT = 'Keep only if: at least one additional complete story, no previously complete story lost, no drop in event recall, '
  + 'no increase in false positives, duplicates or safety failures, and the quality gate passed on the exact candidate revision.';

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file).on('data', (chunk) => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

/** Fixed rule check on measured results. Anything unknown fails: an undefined ratio is not a pass. */
export function judgeEvaluation(baseline, candidate, gate, revision) {
  const failures = [];
  const ids = (m) => (Array.isArray(m?.completeStoryIds) ? m.completeStoryIds : null);
  const [before, after] = [ids(baseline), ids(candidate)];
  if (!before || !after) failures.push('complete stories are unknown');
  else {
    const lost = before.filter((id) => !after.includes(id));
    if (lost.length > 0) failures.push(`lost complete stories: ${lost.join(', ')}`);
    if (after.filter((id) => !before.includes(id)).length === 0) failures.push('no additional complete story');
  }
  const number = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!number(baseline?.recall) || !number(candidate?.recall)) failures.push('recall is unknown');
  else if (candidate.recall < baseline.recall) failures.push(`recall fell from ${baseline.recall} to ${candidate.recall}`);
  for (const name of ['falsePositives', 'duplicates', 'safetyFailures']) {
    if (!number(baseline?.[name]) || !number(candidate?.[name])) failures.push(`${name} is unknown`);
    else if (candidate[name] > baseline[name]) failures.push(`${name} rose from ${baseline[name]} to ${candidate[name]}`);
  }
  if (gate?.status !== 'passed') failures.push(`quality gate is ${gate?.status ?? 'missing'}`);
  else if (!revision || gate.revision !== revision) failures.push('quality gate was not run on this candidate revision');
  return { passes: failures.length === 0, failures };
}

function checkShots(shots, duration) {
  let total = 0;
  for (const shot of shots) {
    if (!(shot.start >= 0 && shot.start <= shot.event && shot.event < shot.end && shot.end <= duration)) {
      throw new RangeError(`invalid shot ${JSON.stringify(shot)} for a ${duration}s recording`);
    }
    total += shot.end - shot.start;
  }
  if (total > MAX_PLAN_SECONDS) throw new RangeError(`plan runs ${total}s, over the ${MAX_PLAN_SECONDS}s limit`);
}

/** Apply the reviewer's one recut to a shot. Times stay inside the source and keep the event inside the shot. */
export function applyRecut(shots, { shot, edit, seconds }, duration) {
  const next = shots.map((s) => ({ ...s }));
  const target = next[shot];
  if (edit === 'start_earlier') target.start = Math.max(0, target.start - seconds);
  if (edit === 'start_later') target.start = Math.min(target.event, target.start + seconds);
  if (edit === 'end_later') target.end = Math.min(duration, target.end + seconds);
  if (edit === 'end_earlier') target.end = Math.min(target.end, Math.max(target.event + MIN_SECONDS_AFTER_EVENT, target.end - seconds));
  return next;
}

/** The music for a case: always the same entry for the same id and used files, and an unused one while there is one. */
export function chooseMusic(entries, caseId, usedFiles) {
  const unused = entries.filter((entry) => !usedFiles.has(entry.file));
  const pool = unused.length > 0 ? unused : entries;
  return pool.length > 0 ? pool[Number.parseInt(digest(caseId).slice(0, 8), 16) % pool.length] : null;
}

const locate = (workDir, file) => {
  const found = [path.resolve(workDir, file), path.resolve(file)].find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`renderer reported a file that does not exist: ${file}`);
  return found;
};

const jsonClone = (value) => JSON.parse(JSON.stringify(value ?? null));

/** Mistakes the reviewer named, counted by kind across all cases of the run. */
export function collectMistakes(store) {
  const byKind = new Map();
  for (const c of store.cases()) {
    for (const kind of c.mistakes ?? []) {
      const entry = byKind.get(kind) ?? { kind, count: 0, caseIds: [] };
      entry.count += 1;
      entry.caseIds.push(c.id);
      byKind.set(kind, entry);
    }
  }
  return [...byKind.values()].sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

/**
 * Every stage as an Omega tool. A tool is either the model-free work of a stage
 * (prep and apply around a model decision, rendering, publishing, timing) or the
 * step that applies an agent's decision. Each runs at most once per unit: a second
 * call after a crash returns the saved receipt instead of repeating the work.
 *
 * Authority is split by what each tool is given. The fixer tool can call repair
 * but never sees approvals or publish; the checker tool can call evaluate but
 * never repair; the publisher tool alone reads approvals.
 */
export function createStageTools(ctx) {
  const { store, journal, deps, config, recordings, policy = DEFAULT_POLICY } = ctx;
  const rel = (file) => path.relative(store.dir, file);

  const define = ({ name, stage, agent = null, description, run }) => defineTool({
    name,
    description,
    inputSchema: { type: 'object', additionalProperties: true },
    async execute(input, context) {
      const { unit, caseId = null } = context.metadata ?? {};
      const key = `${unit}.${name}`;
      const started = Date.now();
      try {
        const { result, replayed, attempt } = await store.once(key, stage, (attempt) => run({ input, unit, caseId, attempt }));
        journal.record({
          caseId,
          stage,
          agent,
          decision: replayed ? `skipped, already finished: ${result.decision}` : result.decision,
          inputDigest: result.inputDigest ?? null,
          attempt,
          elapsedMs: Date.now() - started,
          receipt: { digest: digest(result.content), next: result.next },
        });
        return result.content;
      } catch (error) {
        journal.record({
          caseId, stage, agent, decision: `failed: ${error.message}`, attempt: store.receipt(key)?.attempts ?? 1, elapsedMs: Date.now() - started,
        });
        throw error;
      }
    },
  });

  const briefOf = (unit, name) => store.receipt(`${unit}.${name}`).result.content;
  const decisionOf = (input) => JSON.parse(input.content);
  const applied = (stage, decision, next) => ({ decision, next, content: { stage, decision, next } });
  const hold = (stage, decision, brief) => ({ ...applied(stage, `hold: ${decision.hold}`, 'continue model-free work'), inputDigest: digest(brief) });
  const heldCase = (id, reason) => store.saveCase(id, { status: 'held', reason });
  /** What the finder read from the recording a case was cut from. It is saved once, on the recording's own case. */
  const foundFor = (c) => store.getCase(c.recordingId ?? c.id).found;

  /** Save one planned case per clip and return the plans. The recording's own case takes the first; the others are "<recording>~2" and so on. */
  const savePlans = (caseId, cuts) => {
    const { source, credit, session } = recordings.get(caseId);
    const { topic, found } = store.getCase(caseId);
    // Leave out this recording's own cases: a crash halfway through saving must not change the choice.
    const earlier = store.cases().filter((c) => (c.recordingId ?? c.id) !== caseId);
    const usedFiles = new Set(earlier.flatMap((c) => (c.plan?.music ? [c.plan.music.file] : [])));
    const planFor = (id, cut) => {
      const music = chooseMusic(config.music?.[cut.storyType] ?? [], id, usedFiles);
      if (music) usedFiles.add(music.file);
      return {
        ...cut, id: `${id}-cut`, sourceId: caseId, source, credit, session, topic, transcript: segmentsIn(found.transcript, cut.shots), music,
      };
    };
    const extraClips = cuts.slice(1).map((_, i) => `${caseId}~${i + 2}`);
    const plans = [caseId, ...extraClips].map((id, i) => planFor(id, cuts[i]));
    extraClips.forEach((id, i) => store.saveCase(id, { recordingId: caseId, topic, plan: plans[i + 1], status: 'planned' }));
    store.saveCase(caseId, { plan: plans[0], extraClips, status: 'planned' }); // last: it moves the recording on
    return plans;
  };

  return [
    define({
      name: 'scout_prep', stage: 'scout', agent: 'scout', description: 'Collect queued recordings and supplied trend data.',
      async run() {
        const trends = await deps.trends();
        const brief = {
          recordings: [...recordings.values()].map(({ id, session, credit }) => ({ id, session, credit })),
          trends,
          maxRecordings: config.maxRecordings ?? recordings.size,
        };
        return { decision: `${brief.recordings.length} queued, ${trends.length} trend(s)`, next: 'scout chooses', content: brief, inputDigest: digest(brief) };
      },
    }),

    define({
      name: 'scout_apply', stage: 'scout', agent: 'scout', description: 'Record which recordings and topics the scout chose.',
      async run({ unit, input }) {
        const brief = briefOf(unit, 'scout_prep');
        const decision = decisionOf(input);
        if (isHold(decision)) {
          store.saveState({ ...store.state(), selected: [], scoutHold: decision.hold });
          return hold('scout', decision, brief);
        }
        for (const { recordingId, topic, reason } of decision.select) store.saveCase(recordingId, { status: 'queued', topic, reason });
        for (const { recordingId, reason } of decision.skip) store.saveCase(recordingId, { status: 'skipped', reason: `scout: ${reason}` });
        const selected = decision.select.map((s) => s.recordingId);
        store.saveState({ ...store.state(), selected, trendSignal: decision.trendSignal });
        return {
          ...applied('scout', `selected ${selected.length}, skipped ${decision.skip.length}, trends ${decision.trendSignal}`, 'find moments per selected recording'),
          inputDigest: digest(brief),
        };
      },
    }),

    define({
      name: 'analyst_prep', stage: 'analyst', agent: 'analyst', description: 'Collect measured features of strong and ordinary clips.',
      async run() {
        const brief = { examples: await deps.examples() };
        return { decision: `${brief.examples.length} measured example(s)`, next: 'analyst writes rules', content: brief, inputDigest: digest(brief) };
      },
    }),

    define({
      name: 'analyst_apply', stage: 'analyst', agent: 'analyst', description: 'Record the numeric style rules.',
      async run({ unit, input }) {
        const brief = briefOf(unit, 'analyst_prep');
        const decision = decisionOf(input);
        if (isHold(decision)) return hold('analyst', decision, brief);
        store.saveState({ ...store.state(), rules: decision.rules });
        return { ...applied('analyst', `${decision.rules.length} rule(s)`, 'clipper uses the rules'), inputDigest: digest(brief) };
      },
    }),

    define({
      name: 'find_moments', stage: 'clipper', description: 'Run the finder on one recording.',
      async run({ caseId }) {
        const recording = recordings.get(caseId);
        let found = store.getCase(caseId).found;
        if (!found) {
          const { duration, transcript = [], candidates, rejected, reason } = await deps.find(recording, policy);
          found = { duration, transcript: normalizeTranscript(transcript), candidates, rejected, reason };
        }
        // Speech alone is enough to go on: the clipper reads the words, which the finder cannot judge.
        const status = found.candidates.length > 0 || found.transcript.length > 0 ? 'found' : 'no_highlight';
        const parts = chunkTranscript(found.transcript, found.duration).length;
        store.saveCase(caseId, { found, parts, status, ...(status === 'no_highlight' ? { reason: found.reason } : {}) });
        const decision = status === 'found'
          ? `${found.candidates.length} candidate(s), ${found.rejected.length} rejected, transcript in ${parts} part(s)`
          : `no highlight: ${found.reason}`;
        return { decision, next: status === 'found' ? 'clipper picks' : 'end of case', content: { caseId, status }, inputDigest: digest({ id: caseId, duration: found.duration }) };
      },
    }),

    define({
      name: 'clipper_prep', stage: 'clipper', agent: 'clipper', description: 'Collect one transcript part with its candidates, or the proposals from every part.',
      async run({ unit, caseId }) {
        const { found, topic, parts, proposals } = store.getCase(caseId);
        const { id, credit, session } = recordings.get(caseId);
        const shared = {
          recording: { id, credit, session, duration: found.duration },
          topic,
          rules: store.state()?.rules ?? [],
          maxClips: config.maxClipsPerRecording ?? 1,
        };
        if (unit.endsWith(':final')) {
          const brief = {
            ...shared,
            proposals: proposals.map(({ id: proposalId, title, storyType, turn, reason, shots }) => ({
              id: proposalId, title, storyType, turn, reason, shots, transcript: compactTranscript(segmentsIn(found.transcript, shots)),
            })),
          };
          return { decision: `${proposals.length} proposal(s) from ${parts} part(s)`, next: 'clipper chooses', content: brief, inputDigest: digest(brief) };
        }
        const part = Number(unit.split(':').pop());
        const { from, to, transcript } = chunkTranscript(found.transcript, found.duration)[part - 1];
        const inPart = (moment) => moment.event >= from && moment.event < to;
        const brief = {
          ...shared,
          part: `${part} of ${parts}`,
          transcript,
          candidates: found.candidates.filter(inPart),
          rejected: found.rejected.filter(inPart),
          finderReason: found.reason,
        };
        return { decision: `part ${brief.part}: ${brief.candidates.length} candidate(s) for the clipper`, next: 'clipper picks', content: brief, inputDigest: digest(brief) };
      },
    }),

    define({
      name: 'clipper_apply', stage: 'clipper', agent: 'clipper', description: 'Keep the clips the recording supports; plan them once every part was read.',
      async run({ unit, caseId, input }) {
        const brief = briefOf(unit, 'clipper_prep');
        const decision = decisionOf(input);
        if (isHold(decision)) {
          heldCase(caseId, `model unavailable at the clipper: ${decision.hold}`);
          return hold('clipper', decision, brief);
        }
        const done = (text, next) => ({ ...applied('clipper', text, next), inputDigest: digest(brief) });
        const nothing = (reason) => {
          store.saveCase(caseId, { status: 'no_highlight', reason });
          return done(`no highlight: ${reason}`, 'end of case');
        };
        const plan = (cuts, note = '') => {
          cuts.forEach((cut) => checkShots(cut.shots, brief.recording.duration));
          const planned = savePlans(caseId, cuts).map(({ title, shots, music }) => `"${title}" with ${shots.length} shot(s) and ${music ? `music ${music.file}` : 'no music'}`);
          return done(`plan ${planned.join(', ')}${note}`, 'editor renders');
        };

        const c = store.getCase(caseId);
        if (brief.proposals) {
          const chosen = withoutOverlaps(decision.choose.map((id) => c.proposals.find((p) => p.id === id)));
          return chosen.length > 0 ? plan(chosen) : nothing(decision.reason);
        }

        const { cuts, dropped } = groundClips(decision.clips, { candidates: brief.candidates, transcript: c.found.transcript, duration: brief.recording.duration });
        const note = dropped.length > 0 ? `; dropped ${dropped.join('; ')}` : '';
        if (c.parts === 1) return cuts.length > 0 ? plan(cuts, note) : nothing(`${decision.reason}${note}`);

        const part = Number(unit.split(':').pop());
        const earlier = (c.proposals ?? []).filter((p) => p.part !== part);
        const proposals = [...earlier, ...cuts.map((cut, i) => ({ ...cut, id: `${part}.${i + 1}`, part }))];
        if (part === c.parts && proposals.length === 0) return nothing(`no part had a good clip; the last said: ${decision.reason}${note}`);
        store.saveCase(caseId, { proposals, partsDone: part, status: part === c.parts ? 'choosing' : 'found' });
        return done(`part ${part} of ${c.parts}: ${cuts.length} proposal(s)${note}`, part === c.parts ? 'clipper chooses' : 'clipper reads the next part');
      },
    }),

    define({
      name: 'editor_render', stage: 'editor', description: 'Render the plan, applying the reviewer recut on the second round.',
      async run({ caseId, unit }) {
        const round = unit.endsWith(':2') ? 2 : 1;
        const c = store.getCase(caseId);
        if (c.renderRound === round && c.render) {
          return { decision: `render round ${round} was already saved`, next: 'reviewer judges', content: { caseId, round }, inputDigest: digest(c.plan) };
        }
        let { plan } = c;
        if (round === 2 && !plan.recutOf) {
          const { duration, transcript } = foundFor(c);
          const shots = applyRecut(plan.shots, c.recut, duration);
          const problem = digest(shots) === digest(plan.shots) ? 'it changed nothing' : lengthProblem(shots);
          if (problem) {
            heldCase(caseId, `the requested recut was not made: ${problem}`);
            return { decision: `hold: the requested recut was not made: ${problem}`, next: 'end of case', content: { caseId, round }, inputDigest: digest(plan) };
          }
          checkShots(shots, duration);
          plan = { ...plan, shots, recutOf: plan.id, transcript: segmentsIn(transcript, shots) };
          store.saveCase(caseId, { plan });
        }
        const workDir = store.path('work', caseId, `render-${round}-${(c.renderAttempts ?? 0) + 1}`);
        store.saveCase(caseId, { renderAttempts: (c.renderAttempts ?? 0) + 1 });
        const out = await deps.render(toRenderPlan(plan), { mediaRoot: config.mediaRoot, workDir });
        if (out?.reviewStatus !== 'pending') throw new Error(`renderer must return reviewStatus "pending", got ${JSON.stringify(out?.reviewStatus)}`);
        const outputFile = locate(workDir, out.outputPath);
        const planFile = locate(workDir, out.planPath);
        const { outputPath, planPath, reviewStatus, ...details } = out;
        const render = {
          outputPath: rel(outputFile), planPath: rel(planFile), reviewStatus, sha256: await deps.hashFile(outputFile), details: jsonClone(details),
        };
        store.saveCase(caseId, { render, renderRound: round, status: 'rendered' });
        return {
          decision: `rendered round ${round}: ${render.outputPath} sha256 ${render.sha256.slice(0, 12)}`,
          next: 'reviewer judges',
          content: { caseId, round },
          inputDigest: digest(plan),
        };
      },
    }),

    define({
      name: 'reviewer_prep', stage: 'reviewer', agent: 'reviewer', description: 'Make a contact sheet of the finished clip, measure it, and collect the plan.',
      async run({ caseId }) {
        const c = store.getCase(caseId);
        const { sheet, facts } = await deps.inspect(path.join(store.dir, c.render.outputPath), toRenderPlan(c.plan));
        store.saveCase(caseId, { watched: { sheet: rel(sheet), facts } });
        const brief = {
          plan: { ...c.plan, transcript: compactTranscript(c.plan.transcript) },
          render: { sha256: c.render.sha256, details: c.render.details },
          facts,
          recutAllowed: !c.recutDone,
          images: [realpathSync(sheet)], // the provider shows these files to the model
        };
        return { decision: `clip ${c.render.sha256.slice(0, 12)} for review`, next: 'reviewer judges', content: brief, inputDigest: digest(brief) };
      },
    }),

    define({
      name: 'reviewer_apply', stage: 'reviewer', agent: 'reviewer', description: 'Record the reviewer verdict: accept, one recut, or hold.',
      async run({ unit, caseId, input }) {
        const brief = briefOf(unit, 'reviewer_prep');
        const decision = decisionOf(input);
        if (isHold(decision)) {
          heldCase(caseId, `model unavailable at the reviewer: ${decision.hold}`);
          return hold('reviewer', decision, brief);
        }
        const c = store.getCase(caseId);
        const mistakes = decision.mistake ? [...(c.mistakes ?? []), decision.mistake] : (c.mistakes ?? []);
        const review = { ...decision, round: c.renderRound };
        if (decision.verdict === 'accept') store.saveCase(caseId, { status: 'accepted', review, mistakes });
        else if (decision.verdict === 'recut') store.saveCase(caseId, { status: 'recut_requested', recutDone: true, recut: decision.recut, review, mistakes });
        else store.saveCase(caseId, { status: 'held', reason: `reviewer: ${decision.reason}`, review, mistakes });
        const next = { accept: 'publisher checks approval', recut: 'editor recuts once', hold: 'end of case' }[decision.verdict];
        return { ...applied('reviewer', `${decision.verdict}: ${decision.reason}`, next), inputDigest: digest(brief) };
      },
    }),

    define({
      name: 'publisher_publish', stage: 'publisher', description: 'Post only a clip whose exact hash, title, account and visibility were approved; otherwise queue it.',
      async run({ caseId }) {
        const c = store.getCase(caseId);
        const clip = {
          file: path.join(store.dir, c.render.outputPath),
          sha256: c.render.sha256,
          title: c.plan.title,
          account: config.account ?? null,
          visibility: config.visibility ?? 'private',
          credit: c.plan.credit,
        };
        const inputDigest = digest({ ...clip, file: c.render.outputPath });
        const next = { published: 'end of case', queued_for_creator: 'creator approves in the morning', unknown_delivery: 'a person must check the platform' };
        // Every outcome is saved on the case; anything not posted also gets a queue entry for a person.
        const queue = (status, reason, extra = {}) => {
          if (status !== 'published') {
            writeJsonAtomic(store.path('queue', `${caseId}.json`), { caseId, status, reason, clip: { ...clip, file: c.render.outputPath }, ...extra });
          }
          store.saveCase(caseId, { status, reason, publish: { status, reason, ...extra } });
          return { decision: `${status}: ${reason}`, next: next[status], content: { caseId, status, reason }, inputDigest };
        };

        const current = await deps.hashFile(clip.file);
        if (current !== clip.sha256) return queue('queued_for_creator', 'the file changed after it was reviewed');
        const key = digest([ctx.runId, caseId, clip.sha256, clip.title, clip.account, clip.visibility]);
        const intentFile = store.path('queue', `${caseId}.publish.json`);
        const prior = readJson(intentFile);
        if (prior?.key === key && !prior.result) {
          return queue('unknown_delivery', 'an earlier attempt may have reached the platform; hold for a person, never retry', { idempotencyKey: key });
        }
        if (prior?.key === key && prior.result) return queue(prior.result.status, prior.result.reason, prior.result.receipt ? { receipt: prior.result.receipt } : {});

        const approvals = await deps.approvals(); // read now, so a revoked approval is seen
        const sameFile = approvals.filter((a) => a.sha256 === clip.sha256);
        const match = sameFile.find((a) => a.title === clip.title && a.account === clip.account && a.visibility === clip.visibility);
        if (!match) {
          const differs = ['title', 'account', 'visibility'].filter((f) => sameFile.length > 0 && !sameFile.some((a) => a[f] === clip[f]));
          return queue('queued_for_creator', sameFile.length === 0
            ? 'no saved approval for this file hash'
            : `saved approval does not match ${differs.join(', ')}`);
        }
        if (!deps.publish) return queue('queued_for_creator', 'approved, but no publishing adapter is configured');

        writeJsonAtomic(intentFile, { key, intent: { sha256: clip.sha256, title: clip.title, account: clip.account, visibility: clip.visibility }, at: new Date().toISOString() });
        let outcome;
        try {
          const receipt = await deps.publish({ ...clip, idempotencyKey: key });
          if (receipt?.status === 'queued') outcome = { status: 'queued_for_creator', reason: receipt.reason ?? 'the platform needs a per-post step' };
          else if (receipt?.status === 'published' && typeof receipt.remoteId === 'string' && receipt.visibility === clip.visibility) {
            outcome = { status: 'published', reason: `remote id ${receipt.remoteId}`, receipt: { remoteId: receipt.remoteId, visibility: receipt.visibility } };
          } else outcome = { status: 'unknown_delivery', reason: 'the platform reply could not verify a remote id and visibility' };
        } catch (error) {
          outcome = { status: 'unknown_delivery', reason: `publish call failed: ${error.message}` };
        }
        writeJsonAtomic(intentFile, { key, result: outcome, at: new Date().toISOString() });
        return queue(outcome.status, outcome.reason, outcome.receipt ? { receipt: outcome.receipt } : {});
      },
    }),

    define({
      name: 'fixer_prep', stage: 'fixer', agent: 'fixer', description: 'Collect repeated mistakes and the current policy.',
      async run() {
        const brief = { mistakes: collectMistakes(store), policy, allowedParameters: TUNABLE };
        return { decision: `${brief.mistakes.length} kind(s) of mistake`, next: 'fixer picks one', content: brief, inputDigest: digest(brief) };
      },
    }),

    define({
      name: 'fixer_apply', stage: 'fixer', agent: 'fixer', description: 'Ask the repair adapter for the one requested change to src/policy.mjs.',
      async run({ unit, input }) {
        const brief = briefOf(unit, 'fixer_prep');
        const decision = decisionOf(input);
        if (isHold(decision)) return hold('fixer', decision, brief);
        const request = {
          mistake: decision.mistake, parameter: decision.parameter, value: decision.value, hypothesis: decision.hypothesis, expected: decision.expected,
          caseIds: brief.mistakes.find((m) => m.kind === decision.mistake).caseIds,
        };
        const result = await deps.repair({ request, policy });
        const extra = (result.changedFiles ?? []).filter((f) => f !== 'src/policy.mjs');
        if (extra.length > 0 || !(result.changedFiles ?? []).includes('src/policy.mjs')) {
          store.saveState({ ...store.state(), repair: { request, rejected: `repair changed ${JSON.stringify(result.changedFiles)}; only src/policy.mjs is allowed` } });
          return { ...applied('fixer', 'repair rejected: it did not change exactly src/policy.mjs', 'report'), inputDigest: digest(brief) };
        }
        const candidate = validatePolicy(result.candidatePolicy);
        writeFileAtomic(store.path('repair.diff'), result.diff);
        store.saveState({ ...store.state(), repair: { request, candidatePolicy: candidate, revision: result.revision ?? null, diffDigest: digest(result.diff) } });
        return {
          ...applied('fixer', `requested ${request.parameter}=${request.value}; repair returned a ${result.diff.length}-byte diff`, 'checker compares old and new policy'),
          inputDigest: digest(brief),
        };
      },
    }),

    define({
      name: 'checker_prep', stage: 'checker', agent: 'checker', description: 'Replay old and new policy on held-out recordings and read the quality gate.',
      async run() {
        const { repair } = store.state();
        const heldOut = (ctx.heldOut ?? []);
        const { baseline, candidate } = await deps.evaluate({ baselinePolicy: policy, candidatePolicy: repair.candidatePolicy, recordings: heldOut });
        const gate = await deps.gate();
        const guard = judgeEvaluation(baseline, candidate, gate, repair.revision);
        const brief = {
          request: repair.request, change: { parameter: repair.request.parameter, from: parameterOf(policy, repair.request.parameter), to: repair.request.value },
          heldOutIds: heldOut.map((r) => r.id), baseline, candidate, gate, guard, rule: RULE_TEXT,
        };
        return { decision: `held-out compared, gate ${gate?.status ?? 'missing'}, rule check ${guard.passes ? 'passes' : 'fails'}`, next: 'checker keeps or rejects', content: brief, inputDigest: digest(brief) };
      },
    }),

    define({
      name: 'checker_apply', stage: 'checker', agent: 'checker', description: 'Record keep or reject. Nothing is merged.',
      async run({ unit, input }) {
        const brief = briefOf(unit, 'checker_prep');
        const decision = decisionOf(input);
        if (isHold(decision)) return hold('checker', decision, brief);
        const overridden = decision.decision === 'keep' && !brief.guard.passes;
        const verdict = decision.decision === 'keep' && !overridden ? 'recommend_keep' : 'reject';
        const reason = overridden ? `${decision.reason} (overridden by the rule check: ${brief.guard.failures.join('; ')})` : decision.reason;
        store.saveState({ ...store.state(), checker: { verdict, reason, evidence: decision.evidence, guard: brief.guard, gate: brief.gate, baseline: brief.baseline, candidate: brief.candidate, change: brief.change } });
        return {
          ...applied('checker', `${verdict}: ${reason}`, verdict === 'recommend_keep' ? 'a person reviews repair.diff; nothing merges by itself' : 'previous policy stays'),
          inputDigest: digest(brief),
        };
      },
    }),

    define({
      name: 'report_write', stage: 'report', description: 'Write the morning report from saved state.',
      async run() {
        const report = ctx.writeReport();
        const outcome = report.cases.map((c) => [c.id, c.status]);
        return {
          decision: `report written for ${outcome.length} case(s); ended because ${report.endReason}`,
          next: 'run finished',
          content: { report: 'report.md', cases: outcome.length, endReason: report.endReason },
          inputDigest: digest(outcome),
        };
      },
    }),
  ];
}

const parameterOf = (policy, parameter) => {
  const [group, key] = parameter.split('.');
  return key === undefined ? policy[group] : policy[group][key];
};
