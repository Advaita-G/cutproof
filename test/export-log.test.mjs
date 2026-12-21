import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { exportLog, main } from '../src/export-log.mjs';
import { writeJsonAtomic } from '../src/journal.mjs';

const record = (second, decision, over = {}) => ({
  ts: `2026-12-21T01:00:0${second}.000Z`, runId: 'r1', caseId: 'a', stage: 'clipper', agent: null, decision, inputDigest: 'abc', attempt: 1, elapsedMs: 40, receipt: null, ...over,
});

function makeRun(lines) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cutproof-export-'));
  const runDir = path.join(dir, 'runs', 'night-1');
  mkdirSync(runDir, { recursive: true });
  writeFileSync(path.join(runDir, 'journal.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
  writeJsonAtomic(path.join(runDir, 'state.json'), { status: 'finished' });
  writeJsonAtomic(path.join(runDir, 'cases', 'a.json'), {
    id: 'a', found: { transcript: [{ start: 1, end: 5, text: 'My sister told me' }, { start: 5, end: 9, text: 'you don’t even like the dog. No way!' }] },
  });
  return { runDir, outDir: path.join(dir, 'evidence', 'runs') };
}
const read = (file) => readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

describe('exportLog', () => {
  const lines = [
    record(1, 'plan "No way" with 1 shot(s)'),
    record(2, 'accept: he says sister told me you don\'t even like it, then a stare'),
    '{"ts":"2026-12-21T0',
    record(3, 'failed: cannot read /Users/someone/media/a.mp4', { attempt: 2, receipt: { unit: 'clip:a:1', callsUsed: 7, transcript: [{ text: 'secret' }] } }),
    record(4, 'hold: budget_spent'),
  ];

  it('removes home paths and transcript text and nothing else', () => {
    const { runDir, outDir } = makeRun(lines);
    const { file } = exportLog({ runDir, outDir });
    assert.equal(file, path.join(outDir, 'shift-night-1.jsonl'));
    const [, ...rows] = read(file);
    assert.deepEqual(rows, [
      { ...lines[0], decision: 'plan "[transcript removed]" with 1 shot(s)' },
      { ...lines[1], decision: 'accept: he says [transcript removed] it, then a stare' },
      { unreadableLine: true },
      { ...lines[3], decision: 'failed: cannot read ~/media/a.mp4', receipt: { unit: 'clip:a:1', callsUsed: 7, transcript: '[transcript removed]' } },
      lines[4],
    ]);
  });

  it('says what it removed on its first line', () => {
    const { runDir, outDir } = makeRun(lines);
    const [note] = read(exportLog({ runDir, outDir }).file);
    assert.equal(note.source, 'runs/night-1/journal.jsonl');
    assert.equal(note.runStatus, 'finished');
    assert.equal(note.journalLines, 5);
    assert.equal(note.transcriptsChecked, 1);
    assert.deepEqual(note.removed, { textsWithHomePaths: 1, transcriptPassages: 3, unreadableLines: 1 });
    assert.match(note.exportNote, /Times, order, outcomes and counts are unchanged/);
  });

  it('leaves the journal itself alone and refuses a run without one', () => {
    const { runDir, outDir } = makeRun(lines);
    const before = readFileSync(path.join(runDir, 'journal.jsonl'), 'utf8');
    exportLog({ runDir, outDir });
    assert.equal(readFileSync(path.join(runDir, 'journal.jsonl'), 'utf8'), before);
    assert.throws(() => exportLog({ runDir: path.join(runDir, 'missing'), outDir }), /ENOENT/);
    assert.equal(main([]), 2);
  });
});
