import { quoteInside, tokensOf, wordsInside } from './transcript.mjs';

export const MIN_CLIP_SECONDS = 12;
export const MAX_CLIP_SECONDS = 31;
export const MIN_SECONDS_AFTER_EVENT = 0.5;
const MIN_LEAD_SECONDS = 1.5; // less than this before the event and the viewer misses the action
const LEAD_SECONDS = 2.5;
const ROUNDING = 0.05; // the model may round the times it was given

const overlap = (some, others) => some.some((a) => others.some((b) => a.start < b.end && b.start < a.end));
const inShot = (shots, time) => shots.some((s) => time >= s.start && time < s.end);

export const clipSeconds = (shots) => shots.reduce((sum, s) => sum + s.end - s.start, 0);

/** Null when the clip length is allowed, otherwise what is wrong with it. */
export function lengthProblem(shots) {
  const total = clipSeconds(shots);
  if (total >= MIN_CLIP_SECONDS - ROUNDING && total <= MAX_CLIP_SECONDS + ROUNDING) return null;
  return `it would run ${total.toFixed(1)}s, outside ${MIN_CLIP_SECONDS} to ${MAX_CLIP_SECONDS}s`;
}

/** Check one pick against the recording. Returns {shot} or {problem}. */
function checkPick(pick, { candidates, transcript, duration }) {
  if (pick.candidateId) {
    const candidate = candidates.find((c) => c.id === pick.candidateId);
    const start = pick.start ?? candidate.start;
    const end = pick.end ?? candidate.end;
    const inside = start >= candidate.start - ROUNDING && end <= candidate.end + ROUNDING;
    if (!inside || start > candidate.event || end <= candidate.event) return { problem: `a pick leaves the window of ${candidate.id} or cuts its event` };
    return { shot: { start: Math.max(start, candidate.start), event: candidate.event, end: Math.min(end, candidate.end) } };
  }
  const { start, event, quote } = pick;
  if (pick.end > duration + ROUNDING) return { problem: 'a spoken moment ends after the recording' };
  if (!quoteInside(transcript, quote, pick)) return { problem: 'a quote is not in the transcript inside its range' };
  return { shot: { start, event, end: Math.min(pick.end, duration) } };
}

/**
 * Streamers speak after the action, so a shot that starts on its event starts too late.
 * Start it earlier and, if the clip is then too long, take the excess from the silent tail.
 * The shot stays as it was when it would run into taken footage or lose a spoken word.
 */
function withLead(shots, index, taken, transcript) {
  const shot = shots[index];
  const start = Math.max(0, shot.event - LEAD_SECONDS);
  if (shot.event - shot.start >= MIN_LEAD_SECONDS || start >= shot.start) return shot;

  const room = Math.max(0, MAX_CLIP_SECONDS - clipSeconds(shots));
  const excess = Math.max(0, shot.start - start - room);
  const led = { ...shot, start, end: shot.end - excess };
  const spokenEnds = transcript.flatMap((s) => s.words).filter((w) => w.start < shot.end && w.end > shot.start).map((w) => w.end);
  const cutsTooMuch = excess > 0 && led.end < Math.max(shot.event + MIN_SECONDS_AFTER_EVENT, ...spokenEnds);
  return cutsTooMuch || overlap([led], [...taken, ...shots.filter((_, i) => i !== index)]) ? shot : led;
}

/** `taken` is the footage of the clips already kept. */
function checkClip(clip, context, taken) {
  const checked = clip.picks.map((pick) => checkPick(pick, context));
  const problem = checked.find((c) => c.problem)?.problem;
  if (problem) return { problem };
  const shots = checked.map((c) => c.shot);
  if (shots.some((shot, i) => overlap([shot], shots.slice(i + 1)))) return { problem: 'it repeats the same footage' };
  clip.picks.forEach((pick, i) => {
    if (!pick.candidateId) shots[i] = withLead(shots, i, taken, context.transcript);
  });
  return { shots, problem: lengthProblem(shots) };
}

/**
 * Keep only clips the recording supports. A clip with an invented quote, a bad length or
 * footage already used is dropped with a reason. Emphasis, labels and the turn are
 * decoration: one that does not match the footage is left out and the clip stays.
 */
export function groundClips(clips, context) {
  const cuts = [];
  const dropped = [];
  for (const clip of clips) {
    const taken = cuts.flatMap((cut) => cut.shots);
    const { shots, problem } = checkClip(clip, context, taken);
    const why = problem ?? (overlap(shots, taken) ? 'it overlaps an earlier clip' : null);
    if (why) {
      dropped.push(`"${clip.title}": ${why}`);
      continue;
    }
    const said = new Set(shots.flatMap((shot) => wordsInside(context.transcript, shot)).flatMap((w) => tokensOf(w.text)));
    cuts.push({
      title: clip.title,
      storyType: clip.storyType,
      reason: clip.reason,
      shots,
      candidateIds: clip.picks.flatMap((p) => (p.candidateId ? [p.candidateId] : [])),
      quotes: clip.picks.flatMap((p) => (p.candidateId ? [] : [p.quote])),
      turn: inShot(shots, clip.turn) ? clip.turn : null,
      emphasis: (clip.emphasis ?? []).filter((e) => tokensOf(e.word).length === 1 && said.has(tokensOf(e.word)[0])),
      labels: (clip.labels ?? []).filter((label) => overlap([label], shots)),
    });
  }
  return { cuts, dropped };
}

/** Neighbouring transcript parts share some text, so two of them can propose the same moment: keep the first. */
export function withoutOverlaps(cuts) {
  return cuts.reduce((kept, cut) => (kept.some((k) => overlap(k.shots, cut.shots)) ? kept : [...kept, cut]), []);
}
