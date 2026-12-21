import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadManifest } from '../src/manifest.mjs';

const line = (overrides = {}) =>
  JSON.stringify({ id: 'a', source: 'takes/a.mp4', credit: 'Creator A', rights: 'process', session: 's1', ...overrides });

describe('loadManifest', () => {
  let base;
  let root;
  const write = (...lines) => {
    const file = path.join(base, 'manifest.jsonl');
    writeFileSync(file, lines.join('\n'));
    return file;
  };
  const rejects = (lines, pattern) => assert.rejects(loadManifest(write(...lines), root), pattern);

  before(() => {
    base = mkdtempSync(path.join(tmpdir(), 'cutproof-manifest-'));
    root = path.join(base, 'media');
    mkdirSync(path.join(root, 'takes'), { recursive: true });
    mkdirSync(path.join(base, 'outside'));
    writeFileSync(path.join(root, 'takes', 'a.mp4'), 'a');
    writeFileSync(path.join(root, 'takes', 'b.mp4'), 'b');
    writeFileSync(path.join(base, 'outside', 'secret.mp4'), 'x');
    symlinkSync(path.join(base, 'outside', 'secret.mp4'), path.join(root, 'takes', 'link.mp4'));
    symlinkSync(path.join(base, 'outside'), path.join(root, 'linked-dir'));
  });
  after(() => rmSync(base, { recursive: true, force: true }));

  it('loads valid entries and skips blank lines', async () => {
    const entries = await loadManifest(write(line(), '', line({ id: 'b', source: 'takes/b.mp4' })), root);
    assert.deepEqual(entries.map((e) => e.id), ['a', 'b']);
    assert.ok(entries[0].file.endsWith(path.join('takes', 'a.mp4')));
  });

  it('rejects unknown and missing fields with the line number', async () => {
    await rejects([line(), line({ extra: 1 })], /line 2: unknown field "extra"/);
    await rejects([JSON.stringify({ id: 'a', source: 'takes/a.mp4', credit: 'c', rights: 'process' })], /line 1: missing field "session"/);
  });

  it('rejects bad JSON, non-objects and wrong types', async () => {
    await rejects(['{nope'], /line 1: invalid JSON/);
    await rejects(['[1]'], /line 1: expected a JSON object/);
    await rejects([line({ credit: 5 })], /line 1: field "credit"/);
  });

  it('rejects rights other than process', async () => {
    await rejects([line({ rights: 'unknown' })], /line 1: rights must be "process"/);
  });

  it('rejects duplicate ids', async () => {
    await rejects([line(), line({ source: 'takes/b.mp4' })], /line 2: duplicate id "a" \(first used on line 1\)/);
  });

  it('rejects absolute paths and URLs', async () => {
    await rejects([line({ source: '/etc/passwd' })], /line 1: .*absolute/);
    await rejects([line({ source: 'http://example.com/a.mp4' })], /line 1: .*URL/);
    await rejects([line({ source: 'file:///etc/passwd' })], /line 1: .*URL/);
  });

  it('rejects paths that escape the media root', async () => {
    await rejects([line({ source: '../outside/secret.mp4' })], /line 1: .*escapes the media root/);
  });

  it('rejects symlinks that escape the media root', async () => {
    await rejects([line({ source: 'takes/link.mp4' })], /line 1: .*outside the media root/);
    await rejects([line({ source: 'linked-dir/secret.mp4' })], /line 1: .*outside the media root/);
  });

  it('rejects missing files and an empty manifest', async () => {
    await rejects([line({ source: 'takes/missing.mp4' })], /line 1: source file not found/);
    await rejects([''], /no entries/);
  });
});
