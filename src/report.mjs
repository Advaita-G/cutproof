import { readJournal, redact, writeFileAtomic, writeJsonAtomic } from './journal.mjs';

const ORDER = ['published', 'queued_for_creator', 'unknown_delivery', 'held', 'no_highlight', 'failed', 'skipped', 'planned', 'queued'];
const TITLES = {
  published: 'Posted (remote id and visibility verified)',
  queued_for_creator: 'Queued for the creator (not posted)',
  unknown_delivery: 'Unknown delivery (a person must check)',
  held: 'Held',
  no_highlight: 'No highlight found',
  failed: 'Failed and skipped',
  skipped: 'Skipped by the scout',
  planned: 'Planned but not rendered before the run ended',
  queued: 'Not reached before the run ended',
};

const seconds = (n) => `${Math.round(n * 100) / 100}s`;

function describeCase(c) {
  const lines = [`- **${c.id}** — ${c.plan?.title ?? c.reason ?? c.status}`];
  if (c.topic) lines.push(`  - topic: ${c.topic}`);
  if (c.plan) {
    const shots = c.plan.shots.map((s) => `${seconds(s.start)}–${seconds(s.end)} (event ${seconds(s.event)})`).join(', ');
    lines.push(`  - source: ${c.plan.source}, credit ${c.plan.credit}, shots ${shots}`);
  }
  if (c.render) lines.push(`  - clip: ${c.render.outputPath} sha256 ${c.render.sha256}`);
  if (c.watched) lines.push(`  - contact sheet: ${c.watched.sheet}`);
  if (c.review) lines.push(`  - reviewer: ${c.review.verdict} — ${c.review.reason}${c.review.timestamp === null ? '' : ` (at ${seconds(c.review.timestamp)})`}`);
  if (c.recut) lines.push(`  - recut requested: shot ${c.recut.shot} ${c.recut.edit} by ${seconds(c.recut.seconds)}`);
  if (c.reason && c.status !== 'published') lines.push(`  - reason: ${c.reason}`);
  if (c.publish?.receipt) lines.push(`  - receipt: remote id ${c.publish.receipt.remoteId}, ${c.publish.receipt.visibility}`);
  return lines.join('\n');
}

/** Roles that actually ran, from the journal: a role counts only when it logged a real decision. */
function rolesThatRan(records) {
  const roles = new Map();
  for (const r of records) {
    if (!r.stage || ['shift', 'unit', 'model'].includes(r.stage)) continue;
    if (/^skipped/.test(r.decision ?? '')) continue; // a skip is not a decision
    const entry = roles.get(r.stage) ?? { stage: r.stage, agent: r.agent, steps: 0, holds: 0, failures: 0 };
    entry.steps += 1;
    if (/^hold/.test(r.decision ?? '')) entry.holds += 1;
    if (/^failed/.test(r.decision ?? '')) entry.failures += 1;
    roles.set(r.stage, entry);
  }
  return [...roles.values()];
}

/** Write report.md and report.json for the morning. Nothing here is invented: every line comes from saved state. */
export function writeReport({ store, journalFile, runId, startedAt, endedAt, endReason, budget, torn }) {
  const state = store.state() ?? {};
  const cases = store.cases();
  const { records } = readJournal(journalFile);
  const roles = rolesThatRan(records);
  const modelCalls = records.filter((r) => r.stage === 'model' && ['ok', 'invalid_output', 'transient', 'failed', 'plan_limit'].includes(r.decision));
  const elapsedMs = Date.parse(endedAt) - Date.parse(startedAt);

  const json = {
    runId,
    startedAt,
    endedAt,
    elapsedMs,
    endReason,
    modelCalls: { used: budget.used, max: budget.max, hold: budget.hold, journaled: modelCalls.length },
    journalTornLines: torn,
    completedByStage: store.completedByStage(),
    rolesThatRan: roles,
    cases: cases.map(({ id, status, topic, reason, plan, render, watched, review, publish }) => ({ id, status, topic, reason, plan, render, watched, review, publish })),
    scoutHold: state.scoutHold ?? null,
    rules: state.rules ?? null,
    repair: state.repair ?? null,
    checker: state.checker ?? null,
  };

  const out = [
    `# CutProof morning report — run ${runId}`,
    '',
    `- Started ${startedAt}, ended ${endedAt} (UTC), elapsed ${Math.round(elapsedMs / 1000)} s.`,
    `- Ended because: ${endReason}.`,
    `- Model calls: ${budget.used} of ${budget.max}${budget.hold ? `; held (${budget.hold.reason}) at ${budget.hold.at}` : ''}.`,
    `- Roles that ran: ${roles.map((r) => `${r.stage}${r.agent ? ' (model)' : ''} ×${r.steps}${r.holds ? `, ${r.holds} hold` : ''}${r.failures ? `, ${r.failures} failed` : ''}`).join('; ') || 'none'}.`,
    `- Journal: ${records.length} records${torn ? `, ${torn} torn line(s) ignored` : ''}.`,
    '',
    '## Clips',
  ];
  for (const status of ORDER) {
    const group = cases.filter((c) => c.status === status);
    if (group.length === 0) continue;
    out.push('', `### ${TITLES[status]} (${group.length})`, ...group.map(describeCase));
  }
  if (cases.length === 0) out.push('', 'No recording was selected.');

  out.push('', '## For the developer');
  if (state.checker) {
    const c = state.checker;
    out.push(
      `- Requested change: ${c.change.parameter} ${c.change.from} → ${c.change.to} (${state.repair.request.hypothesis}).`,
      `- Checker: **${c.verdict}** — ${c.reason}`,
      `- Quality gate: ${c.gate?.status ?? 'missing'}${c.gate?.revision ? ` on ${c.gate.revision}` : ''}.`,
      `- Held-out, baseline vs candidate: ${JSON.stringify(c.baseline)} vs ${JSON.stringify(c.candidate)}.`,
      c.verdict === 'recommend_keep'
        ? '- Next: a person reviews repair.diff and merges it by hand. Nothing merged by itself.'
        : '- Next: the previous policy stays. Read the rejection reason above before the next experiment.',
    );
  } else if (state.repair?.rejected) {
    out.push(`- Fixer asked for a change, but it was rejected: ${state.repair.rejected}.`);
  } else {
    out.push('- No policy experiment ran. See the journal for the reason (no repeated mistake, no repair adapter, no held-out set, model hold, or stop time).');
  }
  out.push('', '## Limits', '- The reviewer saw 18 still frames, the transcript and measured facts for each clip. It did not watch it move or hear it.');

  writeFileAtomic(store.path('report.md'), `${redact(out.join('\n'))}\n`);
  writeJsonAtomic(store.path('report.json'), redact(json));
  return json;
}
