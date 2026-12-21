import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { spokenSpan, toRenderPlan } from '../src/plan.mjs';
import { validatePlan } from '../src/render.mjs';

const casePlan = (over = {}) => ({
  id: 'stream~2-cut',
  sourceId: 'stream',
  source: 'takes/stream.mp4',
  credit: 'Creator A',
  session: 's',
  title: 'The bet',
  topic: 'no-trend-signal',
  reason: 'a bet, then a crash',
  storyType: 'challenge',
  shots: [{ start: 10, event: 15, end: 20 }, { start: 30, event: 32, end: 36 }],
  transcript: [
    { start: 9, end: 12, text: 'So I bet', words: [{ start: 9, end: 9.8, text: 'So' }, { start: 9.8, end: 10.4, text: ' I' }, { start: 10.4, end: 12, text: ' bet.' }] },
    { start: 25, end: 26, text: 'between shots', words: [{ start: 25, end: 25.5, text: 'between' }, { start: 25.5, end: 26, text: 'shots' }] },
    { start: 35, end: 37, text: 'never again', words: [{ start: 35, end: 35.6, text: 'never' }, { start: 35.6, end: 37, text: 'again' }] },
  ],
  turn: 32,
  emphasis: [{ word: 'bet', tone: 'question' }, { word: 'between', tone: 'fail' }],
  labels: [{ text: 'stares', start: 33, end: 40 }],
  ...over,
});

describe('toRenderPlan', () => {
  it('passes the validation the renderer really uses', () => {
    for (const plan of [
      casePlan(),
      casePlan({ turn: null, emphasis: [], labels: [], transcript: [] }),
      casePlan({ id: `${'x'.repeat(64)}-cut`, credit: 'C'.repeat(100), transcript: [{ start: 11, end: 14, text: 'an old transcript\nwithout word times' }] }),
    ]) {
      const rendered = toRenderPlan(plan);
      const checked = validatePlan(rendered);
      assert.deepEqual(checked.shots, rendered.shots);
      assert.deepEqual(checked.words, rendered.words);
      assert.deepEqual(checked.labels, rendered.labels);
      assert.deepEqual(checked.style, rendered.style);
    }
  });

  it('refuses a broken style', () => {
    const plan = toRenderPlan(casePlan());
    for (const change of [
      { storyType: 'boring' },
      { emphasis: [{ shot: 9, word: 'x', tone: 'win' }] },
      { emphasis: [{ shot: 0, word: 'x', tone: 'loud' }] },
      { flashAt: { shot: 0, time: plan.shots[0].end + 1 } },
      { music: { file: '../song.wav', creditLine: 'Someone' } },
      { music: { file: 'song.wav', creditLine: '' } },
      { sparkle: true },
    ]) assert.throws(() => validatePlan({ ...plan, style: { ...plan.style, ...change } }), /invalid plan/);
  });

  it('takes words only from the transcript inside a shot, clipped to it', () => {
    const { words } = toRenderPlan(casePlan());
    assert.deepEqual(words, [
      { shot: 0, start: 10, end: 10.4, text: 'I' },
      { shot: 0, start: 10.4, end: 12, text: 'bet.' },
      { shot: 1, start: 35, end: 35.6, text: 'never' },
      { shot: 1, start: 35.6, end: 36, text: 'again' },
    ]);
  });

  it('gives exactly the agreed fields', () => {
    const plan = toRenderPlan(casePlan());
    assert.deepEqual(Object.keys(plan), ['id', 'credit', 'shots', 'words', 'labels', 'endFreezeSeconds', 'style']);
    assert.equal(plan.id, 'stream-2-cut');
    assert.deepEqual(plan.shots[0], { source: 'takes/stream.mp4', start: 10, event: 15, end: 20, crop: 'center', zoom: 1 });
    assert.deepEqual(plan.labels, [{ shot: 1, start: 33, end: 36, text: 'stares' }]);
    assert.deepEqual(plan.style, {
      storyType: 'challenge', emphasis: [{ shot: 0, word: 'bet.', tone: 'question' }], flashAt: { shot: 1, time: 32 }, music: null,
    });
    assert.equal(toRenderPlan(casePlan({ turn: 25 })).style.flashAt, null);
  });

  it('passes the chosen music through', () => {
    const music = { file: 'music/a.mp3', creditLine: 'Song A by B' };
    assert.deepEqual(toRenderPlan(casePlan({ music })).style.music, music);
  });

  it('does not change the case plan', () => {
    const plan = casePlan();
    toRenderPlan(plan);
    assert.deepEqual(plan, casePlan());
  });

  it('says when speech starts and ends in the clip', () => {
    assert.deepEqual(spokenSpan(toRenderPlan(casePlan())), { firstWordAt: 0, lastWordEnd: 16 });
    assert.deepEqual(spokenSpan(toRenderPlan(casePlan({ transcript: [] }))), { firstWordAt: null, lastWordEnd: null });
  });
});
