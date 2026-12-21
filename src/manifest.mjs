import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const FIELDS = ['id', 'source', 'credit', 'rights', 'session'];
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/**
 * Read a JSONL manifest of approved recordings. Each line holds exactly
 * id, source, credit, rights, session. Returns the entries plus `file`,
 * the real path of the media, which is guaranteed to sit under mediaRoot.
 */
export async function loadManifest(manifestPath, mediaRoot = '.local/media') {
  let root;
  try {
    root = await realpath(path.resolve(mediaRoot));
  } catch {
    throw new Error(`media root not found: ${mediaRoot}`);
  }
  const text = await readFile(manifestPath, 'utf8');
  const entries = [];
  const firstLine = new Map();

  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const n = index + 1;
    const fail = (message) => {
      throw new Error(`manifest line ${n}: ${message}`);
    };

    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      fail(`invalid JSON (${error.message})`);
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      fail('expected a JSON object');
    }
    for (const key of Object.keys(record)) {
      if (!FIELDS.includes(key)) fail(`unknown field "${key}"`);
    }
    for (const key of FIELDS) {
      if (!(key in record)) fail(`missing field "${key}"`);
      if (typeof record[key] !== 'string' || record[key].trim() === '') {
        fail(`field "${key}" must be a non-empty string`);
      }
    }

    const { id, source, rights } = record;
    if (!ID.test(id)) fail(`id "${id}" must use letters, digits, ".", "_" or "-" (max 64)`);
    if (firstLine.has(id)) fail(`duplicate id "${id}" (first used on line ${firstLine.get(id)})`);
    if (rights !== 'process') fail(`rights must be "process", got "${rights}"`);

    if (source.includes('\0')) fail('source contains a NUL byte');
    if (SCHEME.test(source)) fail(`source must be a local relative path, not a URL or drive path: "${source}"`);
    if (path.isAbsolute(source) || source.startsWith('/') || source.startsWith('\\')) {
      fail(`source must be relative to the media root, got absolute path "${source}"`);
    }
    const lexical = path.resolve(root, source);
    if (!inside(root, lexical)) fail(`source "${source}" escapes the media root`);

    let real;
    try {
      real = await realpath(lexical);
    } catch {
      fail(`source file not found: "${source}"`);
    }
    if (!inside(root, real)) fail(`source "${source}" resolves outside the media root (symlink?)`);
    if (!(await stat(real)).isFile()) fail(`source "${source}" is not a regular file`);

    firstLine.set(id, n);
    entries.push({ ...record, file: real });
  }

  if (entries.length === 0) throw new Error('manifest has no entries');
  return entries;
}
