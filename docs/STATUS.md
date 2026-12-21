# Where this branch stopped

Branch `feat/clipper`, stopped on 2026-12-21 so Smaran's side can continue. Nothing is running. Keep whatever is better: take single parts from here, or ignore the branch.

This branch was started from the first plan, before the 12-agent roadmap on `main`. That roadmap is not merged in here.

## What works

| Part | Files | How far it was tested |
|---|---|---|
| Find moments from motion, sound and silence | `src/find.mjs`, `src/signals.mjs`, `src/policy.mjs` | Tests, and one real 34-minute stream in 9 seconds. Its picks were weak: one was the stream intro. |
| Choose a story from the transcript | `src/agents.mjs`, `src/clips.mjs`, `src/transcript.mjs` | Tests, and one real run. It joined "no health items left", "He tricked me!" and "I decapitated him!" into one story. Quotes must really be spoken inside the shot. |
| Render a vertical clip with captions and credit | `src/render.mjs`, `src/captions.mjs`, `src/plan.mjs` | Tests with short made-up videos only. |
| Review a finished clip, allow one recut | `src/watch.mjs`, `src/stages.mjs` | Tests with a fake `claude`. The real image call was never tried. |
| Overnight run on Omega with restart after a crash | `src/shift.mjs`, `src/store.mjs`, `src/journal.mjs`, `src/model.mjs` | Tests only. There is a hard limit on model calls that survives a restart. |
| Fixer that uses Tirion, and an independent checker | `src/shift.mjs`, `src/stages.mjs` | Tests only. |
| Morning report and public log export | `src/report.mjs`, `src/export-log.mjs` | Tests only. |

## What is missing

1. **No finished clip from a real stream yet.** The full process has never run from start to end.
2. **Style is saved but not drawn.** The plan carries emphasis colours, one flash and music in `style`, and `src/render.mjs` checks them. The video does not show or play them yet. The target look is in `docs/CLIP_STYLE.md`. The caption font `@fontsource/montserrat` is installed for it but not used yet.
3. **No music files.** `music` in the config maps a story type to `{file, creditLine}` entries, and the run picks one. No songs are included.
4. **Shots that start before the action** are new. Before that change the real run showed the results screen and missed the kill. The change has tests but was not tried on the stream again.
5. **No download, trend scan or posting.** The run starts from local files, and clips are queued, not posted.
6. **No 6-hour run yet.** The event needs one, with nobody touching it.

## Run it

```sh
npm ci
npm test
node src/shift.mjs --config shift.json --run runs/first
node src/shift.mjs --config shift.json --run runs/first --resume
node src/export-log.mjs --run runs/first
```

It needs Node 22.18 or newer, FFmpeg and a signed-in `claude` command. Paths in the config are relative to the config file:

```json
{
  "manifest": "recordings.jsonl",
  "mediaRoot": "media",
  "transcripts": "transcripts",
  "maxClipsPerRecording": 2,
  "maxModelCalls": 12,
  "visibility": "private"
}
```

`recordings.jsonl` uses the five fields from the integration contract in `docs/PROJECT.md`. Each transcript is `transcripts/<id>.json`, shaped as `{"segments": [{"start", "end", "text", "words": [{"start", "end", "text"}]}]}`.

Git ignores `/runs/`. The export goes to `evidence/runs`, which Git keeps. Commit it, or the judges will not see the log.

## SonarQube

The repo is linked to a free SonarQube Cloud US project, `Advaita-G_cutproof`. The first scan covered only `main`, with 7 lines of code and 0 issues, and the quality gate was not computed. It scans `main` and pull requests by itself, so open a pull request to get this code checked.
