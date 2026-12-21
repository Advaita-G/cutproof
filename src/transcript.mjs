// Transcripts are saved as {segments: [{start, end, text, words: [{start, end, text}]}]}.
// Older files are a plain array of segments without word times.

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;
const MIN_WORD_SECONDS = 0.05; // speech models sometimes give a word no length
const EDGE_SECONDS = 0.05; // the model sees rounded times, so allow that much at the edge of a range
const MAX_CHUNK_CHARS = 24_000;
const CHUNK_OVERLAP_SECONDS = 40; // longer than any clip, so a moment on a boundary is whole in one chunk

const round = (n) => Math.round(n * 100) / 100;

/** Every word of a text, lower case and without punctuation, with its position in the text. */
export const wordSpans = (text) => Array.from(text.matchAll(WORD), (match) => ({
  token: match[0].toLowerCase().replace(/['’]/g, ''), start: match.index, end: match.index + match[0].length,
}));
export const tokensOf = (text) => wordSpans(text).map((span) => span.token);
/** Tokens as one string that can be searched without matching half a word. */
export const phrase = (tokens) => ` ${tokens.join(' ')} `;

export const segmentsOf = (transcript) => (Array.isArray(transcript) ? transcript : transcript?.segments);

const isTimed = (item) => Number.isFinite(item?.start) && Number.isFinite(item?.end) && item.start >= 0 && item.end >= item.start
  && typeof item.text === 'string' && item.text.trim() !== '';

/** Spread the words of a text evenly over its time. */
function spread({ start, end, text }) {
  const parts = text.replace(/\p{Cc}/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const last = Math.max(end, start + MIN_WORD_SECONDS);
  const step = (last - start) / parts.length;
  return parts.map((part, i) => ({ start: start + i * step, end: i + 1 === parts.length ? last : start + (i + 1) * step, text: part.slice(0, 80) }));
}

/** Read either saved shape. Every segment comes back with words; without word times they are evenly spaced estimates. */
export function normalizeTranscript(transcript) {
  const segments = segmentsOf(transcript);
  if (!Array.isArray(segments)) throw new TypeError('a transcript must be a list of segments or {segments: [...]}');
  return segments.filter(isTimed).map((segment) => {
    const timed = (Array.isArray(segment.words) ? segment.words : []).filter(isTimed).flatMap(spread);
    return {
      start: segment.start,
      end: Math.max(segment.end, segment.start + MIN_WORD_SECONDS),
      text: segment.text.replace(/\s+/g, ' ').trim(),
      words: timed.length > 0 ? timed : spread(segment),
    };
  }).sort((a, b) => a.start - b.start);
}

/** One "start-end text" line per segment. */
const lineOf = (segment) => `${round(segment.start)}-${round(segment.end)} ${segment.text}`;
export const compactTranscript = (segments) => segments.map(lineOf).join('\n');

export const segmentsIn = (transcript, ranges) => transcript.filter((s) => ranges.some((r) => s.end > r.start && s.start < r.end));

/** Words spoken wholly inside a range. */
export const wordsInside = (transcript, { start, end }) => transcript.flatMap((s) => s.words)
  .filter((w) => w.start >= start - EDGE_SECONDS && w.end <= end + EDGE_SECONDS);

/** Whether the quote was really said, word for word, inside the range. */
export function quoteInside(transcript, quote, range) {
  const wanted = tokensOf(quote);
  const said = wordsInside(transcript, range).flatMap((w) => tokensOf(w.text));
  return wanted.length > 0 && phrase(said).includes(phrase(wanted));
}

/**
 * Split a normalised transcript into parts of bounded size. Parts overlap in text, but
 * from..to never does, so each finder candidate belongs to exactly one part.
 */
export function chunkTranscript(transcript, duration) {
  if (transcript.length === 0) return [{ from: 0, to: duration, transcript: '' }];
  const lines = transcript.map(lineOf);
  const chunks = [];
  let first = 0;
  let from = 0;
  for (;;) {
    let next = first;
    let size = 0;
    while (next < lines.length && (next === first || size + lines[next].length < MAX_CHUNK_CHARS)) {
      size += lines[next].length + 1;
      next += 1;
    }
    const isLast = next === lines.length;
    const to = isLast ? duration : transcript[next].start;
    chunks.push({ from, to, transcript: lines.slice(first, next).join('\n') });
    if (isLast) return chunks;
    let back = next;
    while (back - 1 > first && transcript[back - 1].start >= to - CHUNK_OVERLAP_SECONDS) back -= 1;
    first = back;
    from = to;
  }
}
