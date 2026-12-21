// TEST ONLY. A scripted stand-in for the `claude` process. It is passed to the real
// claude-cli provider as `execute`, so budget, retry and JSON validation run for real,
// but no model is called. Nothing in src/ imports this file.

const AGENT_BY_TITLE = [
  ['Trend Scout', 'scout'],
  ['Editing Analyst', 'analyst'],
  ['Clipper', 'clipper'],
  ['Quality Auditor', 'reviewer'],
  ['Fixer', 'fixer'],
  ['Independent Evaluator', 'checker'],
];

const looked = { frames: 'a face in every frame', captionsHideFaces: false, storySurvives: true, worthWatching: true };

/** A clip in the clipper's reply format around the given picks. */
export const clipReply = (title, picks, over = {}) => ({
  title, storyType: 'challenge', turn: 0, picks, emphasis: [], labels: [], reason: 'setup, turn, then the reaction', ...over,
});

const defaults = {
  scout: (brief) => ({
    trendSignal: brief.trends.length > 0 ? 'found' : 'none',
    select: brief.recordings.slice(0, brief.maxRecordings).map((r) => ({
      recordingId: r.id, topic: brief.trends[0]?.topic ?? 'no-trend-signal', reason: 'queued and rights-cleared',
    })),
    skip: brief.recordings.slice(brief.maxRecordings).map((r) => ({ recordingId: r.id, reason: 'over tonight\'s limit' })),
  }),
  analyst: (brief) => {
    const strong = brief.examples.filter((e) => e.group === 'strong');
    const lengths = strong.map((e) => e.features.lengthSeconds);
    return {
      rules: [{
        feature: 'lengthSeconds', kind: 'between', min: Math.min(...lengths), max: Math.max(...lengths), evidenceIds: strong.map((e) => e.id), note: 'strong clips were shorter',
      }],
    };
  },
  clipper: (brief) => ({
    clips: [clipReply(`Clip ${brief.recording.id}`, [{ candidateId: brief.candidates[0].id }], { turn: brief.candidates[0].event })], reason: 'one clear story',
  }),
  // Recuts the first render of a and b, accepts everything else.
  reviewer: (brief) => (brief.recutAllowed && brief.plan.sourceId !== 'c'
    ? { ...looked, verdict: 'recut', reason: 'starts after the setup sentence', timestamp: 0.5, mistake: 'late_start', recut: { shot: 0, edit: 'start_earlier', seconds: 2 } }
    : { ...looked, verdict: 'accept', reason: 'setup, action and reaction are present', timestamp: null, mistake: null }),
  fixer: () => ({
    mistake: 'late_start', parameter: 'lookbackSeconds', value: 14, hypothesis: 'two more seconds of lookback keeps the setup', expected: 'fewer late starts',
  }),
  checker: () => ({ decision: 'keep', reason: 'more complete stories and nothing worse', evidence: ['completeStoryIds gained h2', 'gate passed'] }),
};

/** Returns execute(); `overrides[agent](brief, calls)` replaces a default reply, and `calls` lists every call made. */
export function scriptedClaude(overrides = {}) {
  const calls = [];
  const execute = async ({ prompt, images }) => {
    const [, agent] = AGENT_BY_TITLE.find(([title]) => prompt.includes(`You are the ${title}`));
    const brief = JSON.parse(prompt.split('## Input\n')[1].split('\n\nAnswer with exactly')[0]);
    calls.push({ agent, brief, images });
    const reply = (overrides[agent] ?? defaults[agent])(brief, calls);
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(reply) }), stderr: '', timedOut: false };
  };
  return Object.assign(execute, { calls });
}
