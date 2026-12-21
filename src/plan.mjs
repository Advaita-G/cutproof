import { normalizeTranscript, tokensOf } from './transcript.mjs';

const END_FREEZE_SECONDS = 1;
const MIN_ON_SCREEN_SECONDS = 0.01;
const MAX_WORDS = 240;
const MAX_CREDIT_CHARS = 80;

const round = (n) => Math.round(n * 100) / 100;

/** Turn a case's edit plan into the exact plan the renderer accepts. Pure. */
export function toRenderPlan(casePlan) {
  const shots = casePlan.shots.map(({ start, event, end, crop = 'center', zoom = 1 }) => ({ source: casePlan.source, start, event, end, crop, zoom }));

  // Put timed text into every shot it touches, clipped to that shot.
  const place = (items) => shots.flatMap((shot, index) => items
    .map(({ start, end, text }) => ({ shot: index, start: Math.max(start, shot.start), end: Math.min(end, shot.end), text }))
    .filter((item) => item.end - item.start >= MIN_ON_SCREEN_SECONDS));

  const words = place(normalizeTranscript(casePlan.transcript ?? []).flatMap((segment) => segment.words)).slice(0, MAX_WORDS);
  const emphasis = (casePlan.emphasis ?? []).flatMap(({ word, tone }) => {
    const spoken = words.find((w) => tokensOf(w.text).join(' ') === tokensOf(word).join(' '));
    return spoken ? [{ shot: spoken.shot, word: spoken.text, tone }] : [];
  });
  const turn = casePlan.turn ?? null;
  const turnShot = turn === null ? -1 : shots.findIndex((shot) => turn >= shot.start && turn < shot.end);

  return {
    id: casePlan.id.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64),
    credit: casePlan.credit.trim().slice(0, MAX_CREDIT_CHARS),
    shots,
    words,
    labels: place(casePlan.labels ?? []),
    endFreezeSeconds: casePlan.endFreezeSeconds ?? END_FREEZE_SECONDS,
    style: {
      storyType: casePlan.storyType,
      emphasis,
      flashAt: turnShot === -1 ? null : { shot: turnShot, time: turn },
      music: casePlan.music ?? null,
    },
  };
}

/** When speech starts and ends in the finished clip, in clip seconds. Null when nobody speaks. */
export function spokenSpan({ shots, words }) {
  if (words.length === 0) return { firstWordAt: null, lastWordEnd: null };
  const offsets = shots.map((_, i) => shots.slice(0, i).reduce((sum, s) => sum + s.end - s.start, 0));
  const inClip = (shot, time) => offsets[shot] + time - shots[shot].start;
  return {
    firstWordAt: round(Math.min(...words.map((w) => inClip(w.shot, w.start)))),
    lastWordEnd: round(Math.max(...words.map((w) => inClip(w.shot, w.end)))),
  };
}
