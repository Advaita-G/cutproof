import { createCanvas } from '@napi-rs/canvas';

/** Everything on screen stays inside this area: x 90..990, y 300..1500. */
export const SAFE_AREA = Object.freeze({ x: 90, y: 300, w: 900, h: 1200 });
export const CAPTION_BOX = Object.freeze({ x: 90, y: 1000, w: 900, h: 400 });
export const LABEL_BOX = Object.freeze({ x: 90, y: 380, w: 900, h: 240 });
export const CREDIT_BOX = Object.freeze({ x: 90, y: 1430, w: 900, h: 60 });
export const COLORS = Object.freeze({ text: '#FFFFFF', accent: '#FFD60A', outline: '#0B0B0B' });

const FONT_FAMILY = '"Arial Black", "Helvetica Neue", Impact, "DejaVu Sans", Arial, sans-serif';
const MAX_SIZE = 120;
const MIN_SIZE = 16;
const SPLIT_SIZE = 44; // below this size an overlong word is broken across lines
const SENTENCE_END = /[.!?\u2026]["')\]]*$/;

const fontFor = (size) => `900 ${size}px ${FONT_FAMILY}`;
const padFor = (size) => Math.ceil(size * 0.18) + 2; // room for the outline on every side
const lineHeightFor = (size) => Math.round(size * 1.12);

const meter = createCanvas(1, 1).getContext('2d');
function widthOf(text, size) {
  meter.font = fontFor(size);
  return meter.measureText(text).width;
}

/**
 * Group words into short phrases of at most maxWords. A phrase also ends at a
 * shot change, a pause longer than maxGapSeconds or the end of a sentence.
 * Words are never added, dropped or reordered within a shot.
 */
export function groupPhrases(words, { maxWords = 3, maxGapSeconds = 0.8 } = {}) {
  if (!Number.isInteger(maxWords) || maxWords < 1 || maxWords > 3) throw new RangeError('maxWords must be 1, 2 or 3');
  const spoken = words.filter((word) => typeof word.text === 'string' && word.text.trim() !== '');
  const sorted = spoken.map((word, order) => ({ word, order })).sort(
    (a, b) => (a.word.shot ?? 0) - (b.word.shot ?? 0) || a.word.start - b.word.start || a.order - b.order,
  );

  const phrases = [];
  for (const { word } of sorted) {
    const shot = word.shot ?? 0;
    const last = phrases[phrases.length - 1];
    const previous = last?.words[last.words.length - 1];
    const joins = last
      && last.shot === shot
      && last.words.length < maxWords
      && word.start - previous.end <= maxGapSeconds
      && !SENTENCE_END.test(previous.text.trim());
    if (joins) {
      last.words.push(word);
      last.end = Math.max(last.end, word.end);
    } else {
      phrases.push({ shot, start: word.start, end: word.end, words: [word] });
    }
  }
  return phrases;
}

/** Break one token into pieces that each fit within limit. */
function splitToken(token, size, limit) {
  const pieces = [];
  let piece = '';
  for (const char of Array.from(token.text)) {
    if (piece && widthOf(piece + char, size) > limit) {
      pieces.push({ ...token, text: piece });
      piece = '';
    }
    piece += char;
  }
  pieces.push({ ...token, text: piece });
  return pieces;
}

/** Greedy line wrap; null when a single token is wider than the line. */
function wrap(tokens, size, limit) {
  const space = Math.max(widthOf(' ', size), size * 0.25);
  const lines = [];
  let line = null;
  for (const token of tokens) {
    const width = widthOf(token.text, size);
    if (width > limit) return null;
    if (line && line.width + space + width <= limit) {
      line.items.push({ ...token, width });
      line.width += space + width;
    } else {
      line = { items: [{ ...token, width }], width };
      lines.push(line);
    }
  }
  return { lines, space };
}

/**
 * Pick the largest font size at which the text, outline included, fits the box.
 * Words wrap first; below SPLIT_SIZE a word wider than the line is broken up.
 */
export function layoutText(parts, { box = CAPTION_BOX, maxSize = MAX_SIZE } = {}) {
  if (!Array.isArray(parts) || parts.length === 0) throw new TypeError('there is no text to lay out');
  const tokens = parts.map((text, index) => ({ text, index }));
  for (let size = maxSize; size >= MIN_SIZE; size -= 2) {
    const pad = padFor(size);
    const limit = box.w - 2 * pad;
    const items = size <= SPLIT_SIZE
      ? tokens.flatMap((token) => (widthOf(token.text, size) > limit ? splitToken(token, size, limit) : [token]))
      : tokens;
    const wrapped = wrap(items, size, limit);
    if (!wrapped) continue;
    const height = wrapped.lines.length * lineHeightFor(size) + 2 * pad;
    if (height > box.h) continue;
    const widest = Math.max(...wrapped.lines.map((line) => line.width));
    return { size, pad, space: wrapped.space, lines: wrapped.lines, width: Math.ceil(widest) + 2 * pad, height };
  }
  throw new RangeError('text cannot fit inside its box');
}

/**
 * Draw parts (words) as uppercase heavy type with a thick dark outline and
 * the part at index `active` in the accent colour. Returns a PNG cropped to
 * the text plus its position on the 1080x1920 frame, always inside `box`.
 */
export function drawCaption(parts, { active = -1, box = CAPTION_BOX, maxSize = MAX_SIZE, upper = true } = {}) {
  const texts = parts.map((part) => (upper ? String(part).toUpperCase() : String(part)));
  const layout = layoutText(texts, { box, maxSize });
  const { size, pad, space, width, height } = layout;
  const rowHeight = lineHeightFor(size);

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.font = fontFor(size);
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.round(size * 0.2);
  ctx.strokeStyle = COLORS.outline;

  const placed = [];
  layout.lines.forEach((line, row) => {
    let x = (width - line.width) / 2;
    const baseline = pad + row * rowHeight + Math.round(size * 0.88);
    for (const item of line.items) {
      placed.push({ text: item.text, index: item.index, x, baseline });
      x += item.width + space;
    }
  });
  for (const { text, x, baseline } of placed) ctx.strokeText(text, x, baseline);
  for (const { text, index, x, baseline } of placed) {
    ctx.fillStyle = index === active ? COLORS.accent : COLORS.text;
    ctx.fillText(text, x, baseline);
  }

  return {
    png: canvas.toBuffer('image/png'),
    x: box.x + Math.floor((box.w - width) / 2),
    y: box.y + Math.floor((box.h - height) / 2),
    width,
    height,
    size,
    lines: layout.lines.map((line) => line.items.map((item) => item.text).join(' ')),
  };
}
