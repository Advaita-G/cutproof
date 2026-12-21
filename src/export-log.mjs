#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJson, redact, writeFileAtomic } from './journal.mjs';
import { phrase, segmentsOf, tokensOf, wordSpans } from './transcript.mjs';

// Make a run's journal safe to publish:
//   node src/export-log.mjs --run runs/<id> [--out evidence/runs]

const PASSAGE_WORDS = 4; // this many words in a row from the transcript count as transcript text
const REMOVED = '[transcript removed]';
const TRANSCRIPT_FIELDS = new Set(['transcript', 'words', 'quote', 'quotes']);
const IDENTIFIERS = new Set(['ts', 'runId', 'caseId', 'stage', 'agent', 'inputDigest', 'outputDigest', 'digest', 'unit', 'steps']);
const OUTCOME = /^(?:failed|hold|recording failed and skipped|skipped, already finished): /; // kept word for word

/** Everything said in the run's recordings, one text per recording. */
function spokenTexts(runDir) {
  const dir = path.join(runDir, 'cases');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json'))
    .map((f) => segmentsOf(readJson(path.join(dir, f)).found?.transcript))
    .filter((segments) => segments?.length > 0)
    .map((segments) => segments.map((s) => s.text).join(' '));
}

/** Returns a function that replaces transcript passages in a text and says how many it replaced. */
function transcriptRemover(texts) {
  const spoken = texts.map(tokensOf);
  const passages = new Set(spoken.flatMap((tokens) => tokens.map((_, i) => tokens.slice(i, i + PASSAGE_WORDS)))
    .filter((words) => words.length === PASSAGE_WORDS).map((words) => words.join(' ')));
  const searchable = spoken.map(phrase);
  const wasSaid = (tokens) => tokens.length >= 2 && searchable.some((text) => text.includes(phrase(tokens)));

  return (text) => {
    const words = wordSpans(text);
    const hits = new Set();
    words.forEach((_, i) => {
      const next = words.slice(i, i + PASSAGE_WORDS);
      if (passages.has(next.map((w) => w.token).join(' '))) next.forEach((_word, k) => hits.add(i + k));
    });
    for (const quote of text.matchAll(/["“][^"“”]+["”]/g)) {
      const inside = words.filter((w) => w.start >= quote.index && w.end <= quote.index + quote[0].length);
      if (wasSaid(inside.map((w) => w.token))) inside.forEach((w) => hits.add(words.indexOf(w)));
    }
    let clean = '';
    let from = 0;
    let count = 0;
    for (let i = 0; i < words.length; i += 1) {
      if (!hits.has(i)) continue;
      clean += text.slice(from, words[i].start) + REMOVED;
      while (hits.has(i + 1)) i += 1;
      from = words[i].end;
      count += 1;
    }
    return { text: clean + text.slice(from), count };
  };
}

/** Write <outDir>/shift-<id>.jsonl: a first line saying what was removed, then one line per journal line, in order. */
export function exportLog({ runDir, outDir = 'evidence/runs' }) {
  const id = path.basename(path.resolve(runDir));
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(`"${id}" is not a run id`);
  const lines = readFileSync(path.join(runDir, 'journal.jsonl'), 'utf8').split('\n').filter((line) => line.trim() !== '');
  const texts = spokenTexts(runDir);
  const removeTranscript = transcriptRemover(texts);
  const removed = { textsWithHomePaths: 0, transcriptPassages: 0, unreadableLines: 0 };

  const clean = (value, key) => {
    if (TRANSCRIPT_FIELDS.has(key)) {
      removed.transcriptPassages += 1;
      return REMOVED;
    }
    if (Array.isArray(value)) return value.map((item) => clean(item, key));
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, k)]));
    if (typeof value !== 'string') return value;
    const text = redact(value);
    if (text !== value) removed.textsWithHomePaths += 1;
    if (IDENTIFIERS.has(key)) return text;
    const outcome = OUTCOME.exec(text)?.[0] ?? '';
    const rest = removeTranscript(text.slice(outcome.length));
    removed.transcriptPassages += rest.count;
    return outcome + rest.text;
  };

  const records = lines.map((line) => {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      removed.unreadableLines += 1; // cut short by a kill: the line keeps its place but not its content
      return { unreadableLine: true };
    }
    return clean(record);
  });

  const note = {
    exportNote: 'Copy of a run journal. Home paths became "~" (most already were when the journal was written). '
      + `Passages of ${PASSAGE_WORDS} or more transcript words, and quoted ones of 2 or more, became "${REMOVED}". `
      + 'Lines cut short by a kill became {"unreadableLine":true}. Times, order, outcomes and counts are unchanged.',
    source: `runs/${id}/journal.jsonl`,
    runStatus: readJson(path.join(runDir, 'state.json'))?.status ?? 'unknown',
    journalLines: lines.length,
    transcriptsChecked: texts.length,
    removed,
  };
  const file = path.join(outDir, `shift-${id}.jsonl`);
  writeFileAtomic(file, `${[note, ...records].map((record) => JSON.stringify(record)).join('\n')}\n`);
  return { file, note };
}

export function main(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) options[argv[i]] = argv[i + 1];
  const { '--run': runDir, '--out': outDir, ...unknown } = options;
  if (!runDir || Object.keys(unknown).length > 0) {
    process.stderr.write('usage: node src/export-log.mjs --run runs/<id> [--out evidence/runs]\n');
    return 2;
  }
  try {
    const { file, note } = exportLog({ runDir, outDir });
    process.stdout.write(`${file}: ${note.journalLines} journal line(s), removed ${JSON.stringify(note.removed)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`export failed: ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
