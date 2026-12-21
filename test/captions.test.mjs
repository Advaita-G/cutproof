import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { CAPTION_BOX, CREDIT_BOX, LABEL_BOX, SAFE_AREA, drawCaption, groupPhrases, layoutText } from '../src/captions.mjs';

const word = (text, start, shot = 0) => ({ text, start, end: start + 0.3, shot });

async function pixels(png) {
  const image = await loadImage(png);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, data: ctx.getImageData(0, 0, image.width, image.height).data };
}

const alphaAt = ({ width, data }, x, y) => data[(y * width + x) * 4 + 3];

function borderIsClear(image) {
  for (let x = 0; x < image.width; x += 1) {
    if (alphaAt(image, x, 0) || alphaAt(image, x, image.height - 1)) return false;
  }
  for (let y = 0; y < image.height; y += 1) {
    if (alphaAt(image, 0, y) || alphaAt(image, image.width - 1, y)) return false;
  }
  return true;
}

function countAccent({ data }) {
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === 255 && data[i + 1] === 214 && data[i + 2] === 10 && data[i + 3] === 255) count += 1;
  }
  return count;
}

const insideSafeArea = ({ x, y, width, height }) => x >= SAFE_AREA.x
  && y >= SAFE_AREA.y
  && x + width <= SAFE_AREA.x + SAFE_AREA.w
  && y + height <= SAFE_AREA.y + SAFE_AREA.h;

describe('phrase grouping', () => {
  it('makes phrases of at most three words and keeps every word in order', () => {
    const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((text, i) => word(text, i * 0.4));
    const phrases = groupPhrases(words);
    assert.deepEqual(phrases.map((p) => p.words.map((w) => w.text)), [['one', 'two', 'three'], ['four', 'five', 'six'], ['seven']]);
    assert.deepEqual(phrases.map((p) => p.start.toFixed(1)), ['0.0', '1.2', '2.4']);
    assert.ok(Math.abs(phrases[0].end - 1.1) < 1e-9);
    assert.deepEqual(groupPhrases(words, { maxWords: 2 }).map((p) => p.words.length), [2, 2, 2, 1]);
  });

  it('breaks at a long pause, a sentence end and a shot change', () => {
    const pause = groupPhrases([word('no', 0), word('way', 0.4), word('again', 3)]);
    assert.deepEqual(pause.map((p) => p.words.length), [2, 1]);

    const sentence = groupPhrases([word('Stop.', 0), word('Wait', 0.4)]);
    assert.deepEqual(sentence.map((p) => p.words.length), [1, 1]);

    const shots = groupPhrases([word('a', 0, 0), word('b', 0.4, 1)]);
    assert.deepEqual(shots.map((p) => p.shot), [0, 1]);
  });

  it('sorts by shot and time, ignores empty text and never invents words', () => {
    const phrases = groupPhrases([word('b', 1), word('  ', 0.5), word('a', 0.9)]);
    assert.deepEqual(phrases.flatMap((p) => p.words.map((w) => w.text)), ['a', 'b']);
    assert.deepEqual(groupPhrases([]), []);
    assert.throws(() => groupPhrases([word('a', 0)], { maxWords: 4 }), RangeError);
    assert.throws(() => groupPhrases([word('a', 0)], { maxWords: 0 }), RangeError);
  });
});

describe('caption drawing', () => {
  it('keeps a very long word inside the safe area with clear edges', async () => {
    for (const text of ['SUPERCALIFRAGILISTICEXPIALIDOCIOUS'.repeat(3), 'W'.repeat(80), 'W'.repeat(300)]) {
      const drawn = drawCaption([text]);
      assert.ok(insideSafeArea(drawn), `${text.length} chars drawn at ${drawn.x},${drawn.y} ${drawn.width}x${drawn.height}`);
      assert.ok(drawn.x >= CAPTION_BOX.x && drawn.x + drawn.width <= CAPTION_BOX.x + CAPTION_BOX.w);
      assert.ok(drawn.y >= CAPTION_BOX.y && drawn.y + drawn.height <= CAPTION_BOX.y + CAPTION_BOX.h);
      const image = await pixels(drawn.png);
      assert.equal(image.width, drawn.width);
      assert.ok(borderIsClear(image), 'text or outline touches the edge of the image');
      assert.equal(drawn.lines.join('').replaceAll(' ', ''), text);
    }
  });

  it('draws three ordinary words large, uppercase and in the box', () => {
    const drawn = drawCaption(['what', 'a', 'landing']);
    assert.deepEqual(drawn.lines.join(' ').split(' '), ['WHAT', 'A', 'LANDING']);
    assert.ok(drawn.size >= 60, `font size ${drawn.size}`);
    assert.ok(insideSafeArea(drawn));
  });

  it('colours only the current word with the accent', async () => {
    const plain = await pixels(drawCaption(['wait', 'what']).png);
    const first = await pixels(drawCaption(['wait', 'what'], { active: 0 }).png);
    const second = await pixels(drawCaption(['wait', 'what'], { active: 1 }).png);
    assert.equal(countAccent(plain), 0);
    assert.ok(countAccent(first) > 500);
    assert.ok(countAccent(second) > 500);
  });

  it('fits labels and the small credit line in their boxes', () => {
    const label = drawCaption('*STARES*'.split(/\s+/), { box: LABEL_BOX, maxSize: 96 });
    assert.ok(insideSafeArea(label));
    assert.ok(label.y + label.height <= LABEL_BOX.y + LABEL_BOX.h);

    const credit = drawCaption(['Credit:', 'Creator', 'A'], { box: CREDIT_BOX, maxSize: 30, upper: false });
    assert.ok(insideSafeArea(credit));
    assert.ok(credit.size <= 30);
    assert.ok(credit.y >= CREDIT_BOX.y && credit.y + credit.height <= CREDIT_BOX.y + CREDIT_BOX.h);
  });

  it('refuses to lay out nothing', () => {
    assert.throws(() => layoutText([]), TypeError);
    assert.throws(() => drawCaption([]), TypeError);
  });
});
