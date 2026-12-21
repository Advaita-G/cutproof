import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { groundClips, lengthProblem, withoutOverlaps } from '../src/clips.mjs';
import { chunkTranscript, normalizeTranscript, quoteInside } from '../src/transcript.mjs';
import { clipReply } from '../test-support/scripted-claude.mjs';

const segments = [
  { start: 10, end: 14, text: 'You don’t trust me?', words: [{ start: 10, end: 11, text: ' You' }, { start: 11, end: 12, text: ' don’t' }, { start: 12, end: 13, text: ' trust' }, { start: 13, end: 14, text: ' me?' }] },
  { start: 20, end: 24, text: 'Not even a little bit.' },
];
const transcript = normalizeTranscript({ segments });

describe('transcripts', () => {
  it('reads the saved shape and the old array alike', () => {
    assert.deepEqual(normalizeTranscript(segments), transcript);
    assert.deepEqual(transcript[0].words.map((w) => w.text), ['You', 'don’t', 'trust', 'me?'], 'word times are kept');
    assert.deepEqual(transcript[1].words[0], { start: 20, end: 20.8, text: 'Not' }, 'without word times they are spread evenly');
    assert.throws(() => normalizeTranscript({}), TypeError);
  });

  it('drops unusable segments and gives a word without length a short one', () => {
    const [only, ...rest] = normalizeTranscript([{ start: 1, end: 1, text: 'hm' }, { start: 2, end: 3, text: ' ' }, { start: null, end: 3, text: 'x' }]);
    assert.deepEqual(rest, []);
    assert.ok(only.end > only.start && only.words[0].end > only.words[0].start);
  });

  it('finds a quote only word for word and only inside its range', () => {
    assert.ok(quoteInside(transcript, "you don't trust me", { start: 9, end: 15 }));
    assert.ok(quoteInside(transcript, 'Trust me. Not even', { start: 9, end: 24 }), 'a quote may cross sentences');
    assert.ok(!quoteInside(transcript, 'you trust me', { start: 9, end: 15 }));
    assert.ok(!quoteInside(transcript, 'rust me', { start: 9, end: 15 }), 'half a word is not a match');
    assert.ok(!quoteInside(transcript, 'you don’t trust me', { start: 11.5, end: 15 }));
    assert.ok(!quoteInside(transcript, '...', { start: 9, end: 15 }));
  });

  it('splits a long transcript into bounded parts that cover all of it', () => {
    const long = normalizeTranscript(Array.from({ length: 1500 }, (_, i) => ({ start: i * 4, end: i * 4 + 3, text: `line ${i} with a few more words to fill it up` })));
    const chunks = chunkTranscript(long, 6000);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((c) => c.transcript.length <= 24_000));
    assert.equal(chunks[0].from, 0);
    assert.equal(chunks.at(-1).to, 6000);
    chunks.slice(1).forEach((c, i) => {
      assert.equal(c.from, chunks[i].to);
      assert.ok(Number.parseFloat(c.transcript) <= c.from - 31, 'a clip across the boundary is whole in the next part');
    });
    assert.ok(chunks.at(-1).transcript.includes('line 1499 '));
    assert.deepEqual(chunkTranscript([], 50), [{ from: 0, to: 50, transcript: '' }]);
  });
});

describe('groundClips', () => {
  const context = { candidates: [{ id: 'a-1', start: 40, event: 50, end: 80 }], transcript, duration: 100 };
  const spoken = { start: 9, event: 20, end: 25, quote: 'not even a little bit' };
  const ground = (...clips) => groundClips(clips, context);

  it('keeps a real spoken moment and a narrowed candidate', () => {
    const { cuts, dropped } = ground(clipReply('Trust', [spoken]), clipReply('Crash', [{ candidateId: 'a-1', start: 45, end: 65 }]));
    assert.deepEqual(dropped, []);
    assert.deepEqual(cuts.map((c) => c.shots), [[{ start: 9, event: 20, end: 25 }], [{ start: 45, event: 50, end: 65 }]]);
    assert.deepEqual([cuts[0].quotes, cuts[1].candidateIds], [['not even a little bit'], ['a-1']]);
  });

  it('drops what the recording does not support, with the reason', () => {
    const reason = (picks) => ground(clipReply('X', picks)).dropped[0];
    assert.match(reason([{ ...spoken, quote: 'absolutely not' }]), /not in the transcript/);
    assert.match(reason([{ ...spoken, end: 200 }]), /after the recording/);
    assert.match(reason([{ candidateId: 'a-1', start: 30, end: 60 }]), /window of a-1/);
    assert.match(reason([{ candidateId: 'a-1', start: 55, end: 75 }]), /cuts its event/);
    assert.match(reason([{ candidateId: 'a-1' }]), /would run 40\.0s/);
    assert.match(reason([{ ...spoken, start: 19 }]), /would run 7\.5s/, 'the lead counts towards the length');
    assert.match(reason([spoken, spoken]), /repeats the same footage/);
    assert.match(ground(clipReply('A', [spoken]), clipReply('B', [spoken])).dropped[0], /overlaps an earlier clip/);
  });

  it('starts a spoken shot 2.5 s before its event, but never before the recording', () => {
    const shotOf = (over) => ground(clipReply('Trust', [{ ...spoken, ...over }])).cuts[0].shots[0];
    assert.deepEqual(shotOf({ start: 20, end: 38 }), { start: 17.5, event: 20, end: 38 });
    assert.deepEqual(shotOf({ start: 18.5, end: 38 }), { start: 18.5, event: 20, end: 38 }, '1.5 s is enough');
    assert.deepEqual(shotOf({ start: 1, event: 2, end: 16, quote: 'trust me' }), { start: 0, event: 2, end: 16 });
  });

  it('takes the lead from the silent tail when the clip would run too long', () => {
    const [cut] = ground(clipReply('Trust', [{ ...spoken, start: 20, end: 50 }])).cuts;
    assert.deepEqual(cut.shots, [{ start: 17.5, event: 20, end: 48.5 }]);
  });

  it('adds no lead when the tail is spoken and the clip would run too long', () => {
    const talking = { start: 10, event: 10, end: 24, quote: 'not even a little bit' };
    const [cut] = ground(clipReply('Trust', [talking, { candidateId: 'a-1', start: 45, end: 62 }])).cuts;
    assert.deepEqual(cut.shots, [{ start: 10, event: 10, end: 24 }, { start: 45, event: 50, end: 62 }]);
  });

  it('does not shorten a clip that was already too long to make it fit', () => {
    assert.match(ground(clipReply('Trust', [{ ...spoken, start: 20, end: 60 }])).dropped[0], /would run 40\.0s/);
  });

  it('adds no lead that would overlap another shot or an earlier clip', () => {
    const before = { start: 5, event: 10, end: 19, quote: 'you don’t trust me' };
    const late = { ...spoken, start: 20, end: 34 };
    const kept = { start: 20, event: 20, end: 34 };
    assert.deepEqual(ground(clipReply('Both', [before, late])).cuts[0].shots[1], kept);
    assert.deepEqual(ground(clipReply('A', [before]), clipReply('B', [late])).cuts[1].shots, [kept]);
  });

  it('leaves out decoration that does not match the footage and keeps the clip', () => {
    const [cut] = ground(clipReply('Trust', [spoken], {
      turn: 70,
      emphasis: [{ word: 'Trust', tone: 'question' }, { word: 'banana', tone: 'win' }],
      labels: [{ text: 'stares', start: 15, end: 17 }, { text: 'leaves', start: 60, end: 62 }],
    })).cuts;
    assert.equal(cut.turn, null);
    assert.deepEqual(cut.emphasis.map((e) => e.word), ['Trust']);
    assert.deepEqual(cut.labels.map((l) => l.text), ['stares']);
  });

  it('limits length and keeps the first of two overlapping proposals', () => {
    assert.equal(lengthProblem([{ start: 0, end: 12 }]), null);
    assert.equal(lengthProblem([{ start: 0, end: 15 }, { start: 50, end: 66 }]), null);
    assert.match(lengthProblem([{ start: 0, end: 32 }]), /outside 12 to 31s/);
    const cut = (id, start) => ({ id, shots: [{ start, end: start + 20 }] });
    assert.deepEqual(withoutOverlaps([cut('1', 0), cut('2', 10), cut('3', 30)]).map((c) => c.id), ['1', '3']);
  });
});
