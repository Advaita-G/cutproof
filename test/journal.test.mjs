import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Journal, LockHeldError, acquireLock, digest, readJournal, redact, writeJsonAtomic } from '../src/journal.mjs';

const temp = () => mkdtempSync(path.join(tmpdir(), 'cutproof-journal-'));

describe('Journal', () => {
  it('writes one UTC JSON line per record with every required field', () => {
    const file = path.join(temp(), 'journal.jsonl');
    const journal = new Journal({ file, runId: 'run-1', now: () => new Date('2026-12-21T01:02:03.456Z') });
    journal.record({ caseId: 'a', stage: 'clipper', agent: 'clipper', decision: 'picked', inputDigest: digest({ x: 1 }), attempt: 2, elapsedMs: 12, receipt: { next: 'editor' } });
    journal.close();
    const [record] = readJournal(file).records;
    assert.equal(record.ts, '2026-12-21T01:02:03.456Z');
    assert.deepEqual(Object.keys(record).sort(), ['agent', 'attempt', 'caseId', 'decision', 'elapsedMs', 'inputDigest', 'receipt', 'runId', 'stage', 'ts']);
    assert.equal(record.runId, 'run-1');
    assert.equal(record.attempt, 2);
  });

  it('redacts absolute home paths', () => {
    const file = path.join(temp(), 'journal.jsonl');
    const journal = new Journal({ file, runId: 'r' });
    journal.record({ decision: `failed to read ${homedir()}/media/a.mp4 and /Users/someone/x and /home/other/y` });
    journal.close();
    const { decision } = readJournal(file).records[0];
    assert.equal(decision, 'failed to read ~/media/a.mp4 and ~/x and ~/y');
    assert.deepEqual(redact({ nested: ['/Users/bob/secret'] }), { nested: ['~/secret'] });
  });

  it('tolerates a torn last line and keeps appending cleanly', () => {
    const file = path.join(temp(), 'journal.jsonl');
    const first = new Journal({ file, runId: 'r' });
    first.record({ decision: 'one' });
    first.close();
    appendFileSync(file, '{"ts":"2026-12-21T01:0'); // a kill in the middle of a write
    assert.deepEqual(readJournal(file).torn, 1);

    const second = new Journal({ file, runId: 'r' });
    second.record({ decision: 'two' });
    second.close();
    const { records, torn } = readJournal(file);
    assert.deepEqual(records.map((r) => r.decision), ['one', 'two']);
    assert.equal(torn, 1);
  });
});

describe('atomic files', () => {
  it('replace a file whole and leave no temporary file behind', () => {
    const dir = temp();
    const file = path.join(dir, 'state.json');
    writeJsonAtomic(file, { n: 1 });
    writeJsonAtomic(file, { n: 2 });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { n: 2 });
    assert.deepEqual(readdirSync(dir), ['state.json']);
  });
});

describe('run lock', () => {
  it('refuses a second writer while the first is alive', () => {
    const dir = temp();
    const first = acquireLock(dir);
    assert.throws(() => acquireLock(dir), LockHeldError);
    first.release();
    acquireLock(dir).release(); // free again after release
  });

  it('takes over a lock whose owner process is dead', () => {
    const dir = temp();
    const finished = spawnSync(process.execPath, ['-e', '']); // a process that has already exited
    writeFileSync(path.join(dir, 'lock.json'), JSON.stringify({ pid: finished.pid, token: 'old', since: '2026-12-20T00:00:00Z' }));
    const lock = acquireLock(dir);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'lock.json'), 'utf8')).pid, process.pid);
    lock.release();
  });

  it('treats a half-written lock file as dead', () => {
    const dir = temp();
    writeFileSync(path.join(dir, 'lock.json'), '{"pid":');
    acquireLock(dir).release();
  });
});
