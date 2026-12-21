// TEST ONLY. Fake stage functions: a night runs with no model, network or FFmpeg.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_POLICY } from '../src/policy.mjs';

export const clipText = (planId) => `clip:${planId}`;

export const testConfig = (over = {}) => ({
  manifest: null, mediaRoot: '.', transcripts: null, trends: null, examples: null, approvals: null, gateFile: null, evaluator: null, repair: null,
  heldOut: ['held-1'], account: 'creator', visibility: 'private', maxRecordings: null, maxModelCalls: 50, modelTimeoutMs: 5000, model: null, stopAt: null,
  ...over,
});

/**
 * Fakes for every injected stage. Each call is appended to calls.jsonl, so a killed
 * child process still leaves evidence of what started and what finished.
 */
export function makeFakes({
  dir, ids = ['a', 'b', 'c'], heldOut = ['held-1'], noHighlight = [], failFind = [], hang = null, approvals = [], publishCalls = [],
}) {
  const logFile = path.join(dir, 'calls.jsonl');
  const log = (stage, id, phase, detail = null) => appendFileSync(logFile, `${JSON.stringify({ stage, id, phase, detail })}\n`);
  const recordings = [...ids, ...heldOut].map((id) => ({
    id, source: `takes/${id}.mp4`, credit: 'Creator A', rights: 'process', session: `session-${id}`, file: `/fake/${id}.mp4`,
  }));

  return {
    logFile,
    publishCalls,
    calls: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
    deps: {
      loadQueue: async () => recordings,
      trends: async () => [{ topic: 'gta-vi-landing', url: 'https://example.test/trend', date: '2026-12-20', support: 5 }],
      examples: async () => [
        { id: 's1', group: 'strong', features: { lengthSeconds: 22, cutsPerSecond: 0.4 } },
        { id: 's2', group: 'strong', features: { lengthSeconds: 26, cutsPerSecond: 0.5 } },
        { id: 'o1', group: 'ordinary', features: { lengthSeconds: 36, cutsPerSecond: 0.85 } },
      ],
      find: async (recording) => {
        log('find', recording.id, 'start');
        if (failFind.includes(recording.id)) throw new Error(`cannot read ${recording.id}`);
        log('find', recording.id, 'finish');
        return {
          duration: 120,
          transcript: noHighlight.includes(recording.id) ? [] : { segments: [{ start: 50, end: 54, text: 'I bet I can land this.' }] },
          candidates: noHighlight.includes(recording.id) ? [] : [
            { id: `${recording.id}-60000`, sourceId: recording.id, start: 48, event: 60, end: 66, score: 3, cues: [{ kind: 'loudness', time: 60, value: 3 }] },
          ],
          rejected: [],
          reason: noHighlight.includes(recording.id) ? 'no window stands out' : '1 candidate(s) found',
        };
      },
      render: async (plan, { workDir }) => {
        const id = path.basename(plan.shots[0].source, '.mp4');
        const detail = plan.shots[0].start;
        log('render', id, 'start', detail);
        if (hang && hang.id === id && !existsSync(hang.marker)) {
          writeFileSync(hang.marker, 'rendering');
          await new Promise(() => { setInterval(() => {}, 1000); }); // the timer keeps the process alive until the test kills it with SIGKILL
        }
        mkdirSync(workDir, { recursive: true });
        writeFileSync(path.join(workDir, 'clip.mp4'), clipText(plan.id));
        writeFileSync(path.join(workDir, 'plan.json'), JSON.stringify(plan));
        log('render', id, 'finish', detail);
        return { outputPath: 'clip.mp4', planPath: 'plan.json', reviewStatus: 'pending' };
      },
      inspect: async (file) => {
        const sheet = path.join(path.dirname(file), 'contact-sheet.jpg');
        writeFileSync(sheet, 'not a real image');
        return { sheet, facts: { duration: 19, loudnessLufs: -14, silentSpans: [], blackSpans: [], firstWordAt: 2, lastWordEnd: 6 } };
      },
      approvals: async () => (typeof approvals === 'function' ? approvals() : approvals),
      publish: async (clip) => {
        publishCalls.push(clip);
        log('publish', clip.title, 'finish');
        return { status: 'published', remoteId: `remote-${clip.title}`, visibility: clip.visibility };
      },
      repair: async () => ({
        changedFiles: ['src/policy.mjs'],
        diff: '-  lookbackSeconds: 12,\n+  lookbackSeconds: 14,',
        revision: 'rev-1',
        candidatePolicy: { ...DEFAULT_POLICY, lookbackSeconds: 14 },
      }),
      evaluate: async () => ({
        baseline: { completeStoryIds: ['h1'], recall: 0.5, falsePositives: 1, duplicates: 0, safetyFailures: 0, elapsedMs: 40 },
        candidate: { completeStoryIds: ['h1', 'h2'], recall: 0.5, falsePositives: 1, duplicates: 0, safetyFailures: 0, elapsedMs: 42 },
      }),
      gate: async () => ({ status: 'passed', revision: 'rev-1' }),
    },
  };
}
