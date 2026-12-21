import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeSync,
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';

const HOME_PATHS = [/\/Users\/[^/\s"']+/g, /\/home\/[^/\s"']+/g, /[A-Za-z]:\\Users\\[^\\\s"']+/g];

/** Replace absolute home directories in every string with "~". */
export function redact(value) {
  if (typeof value === 'string') {
    const home = homedir();
    let text = home && home !== '/' ? value.split(home).join('~') : value;
    for (const pattern of HOME_PATHS) text = text.replace(pattern, '~');
    return text;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]));
  }
  return value;
}

const canonical = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
};

/** Short, order-independent digest of any JSON value. */
export const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex').slice(0, 16);

function syncDirectory(dir) {
  try {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Some platforms cannot fsync a directory; the file itself is already synced.
  }
}

/** Write a file so a reader sees the old or the new content, never a mix. */
export function writeFileAtomic(file, text) {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(temporary, 'w');
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, file);
  syncDirectory(dir);
}

export const writeJsonAtomic = (file, value) => writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

export class LockHeldError extends Error {
  name = 'LockHeldError';
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

function readOwner(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null; // missing or half-written by an owner that died while creating it
  }
}

/**
 * Take the single-writer lock of a run directory. A lock whose owner process
 * is gone is taken over; a live owner (including this process) is refused.
 */
export function acquireLock(dir) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'lock.json');
  const token = randomBytes(8).toString('hex');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(file, 'wx');
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), token, since: new Date().toISOString() }));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return {
        token,
        release() {
          if (readOwner(file)?.token === token) unlinkSync(file);
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = readOwner(file);
      if (owner && isAlive(owner.pid)) {
        throw new LockHeldError(`run is locked by pid ${owner.pid} since ${owner.since}`);
      }
      try {
        unlinkSync(file); // dead owner: take over
      } catch (unlinkError) {
        if (unlinkError.code !== 'ENOENT') throw unlinkError;
      }
    }
  }
  throw new LockHeldError('could not take the run lock');
}

/** Append-only JSONL log of decisions. Every record is fsynced before record() returns. */
export class Journal {
  #fd;

  constructor({ file, runId, now = () => new Date() }) {
    this.file = file;
    this.runId = runId;
    this.now = now;
    mkdirSync(path.dirname(file), { recursive: true });
    this.#fd = openSync(file, 'a+');
    const size = statSync(file).size;
    if (size > 0) {
      const last = Buffer.alloc(1);
      readSync(this.#fd, last, 0, 1, size - 1);
      // A kill mid-write can leave a torn last line: close it so new records start clean.
      if (last[0] !== 0x0a) {
        writeSync(this.#fd, '\n');
        fsyncSync(this.#fd);
      }
    }
  }

  record(fields) {
    const entry = redact({
      ts: this.now().toISOString(),
      runId: this.runId,
      caseId: null,
      stage: null,
      agent: null,
      decision: null,
      inputDigest: null,
      attempt: 1,
      elapsedMs: 0,
      receipt: null,
      ...fields,
    });
    writeSync(this.#fd, `${JSON.stringify(entry)}\n`);
    fsyncSync(this.#fd);
    return entry;
  }

  close() {
    closeSync(this.#fd);
  }
}

/** Read a journal, skipping lines that are not complete JSON (a torn write). */
export function readJournal(file) {
  if (!existsSync(file)) return { records: [], torn: 0 };
  const records = [];
  let torn = 0;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      torn += 1;
    }
  }
  return { records, torn };
}
