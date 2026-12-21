# CutProof | Overnight stream clipping

**Specification only.** Smarin’s team owns implementation. [Technical checks](TECHNICAL.md) · [Night Shift scorecard](NIGHT_SHIFT.md)

## What a creator gets

Connect authorized game streams or supply untrimmed recordings before bed. CutProof discovers interesting moments, edits original short videos, checks them, and publishes only authorized cuts. In the morning the creator can play each short, jump to its source and see what was posted, queued or rejected. No human supplies the highlight timestamps.

At the same time, developers get a tested change to the clipping algorithm or evidence that the experiments failed. Omega coordinates both loops. Every development change goes through Tirion and independent verification. Export checks protect the result. They cannot replace either loop.

## The first highlight

Start with one untrimmed gaming stream, for example a creator-authorized GTA VI recording with cleared audio. An earlier joke gets a loud reaction. Minutes later the player predicts a perfect landing, misses, stares silently, then laughs. Find the event without a manual cut list. Show the prediction, landing and pause before the reaction. Preserve the natural audio. Cut the dead time outside the story. A clip of laughter alone fails even if every frame exported correctly.

1. **Ingest.** Begin with a permitted local replay. Read a private source list, one JSON object per line. Store media, chat and optional time-aligned speech under a private root. No event, trim start, trim end or answer labels are inputs. For live use, an authorized source adapter later supplies bounded, overlapping chunks with absolute source times, stable IDs and reconnect handling. A recording demo cannot be claimed as live monitoring.
2. **Find moments.** Scan the whole recording in bounded windows. Combine visual action, speech, changes in loudness, pauses and optional chat bursts. Use evidence from multiple cues. Consider quiet moments too. Merge overlapping detections of the same incident. Keep source time, reasons and an explanation for rejected candidates. Return no highlight if evidence is weak.
3. **Understand context.** Look before and after the event to find the setup, action, pause and reaction. Preserve complete sentences and avoid spoilers in the opening caption. Do not force an arbitrary length if the story cannot fit. Return a ranked edit plan with per-shot credit.
4. **Edit.** Claude studies cleared examples with both audio and visuals and directs an original cut. Render a playable portrait MP4 with readable timed captions, intentional gameplay and facecam framing, source sound, balanced levels and creator credit. Target 1080×1920 for delivery. A labeled 540×960 preview is fine for development. When no trusted transcript exists, transcribe permitted speech or hold the captioned deliverable. Never invent dialogue.
5. **Review playback.** Watch and listen to the actual result. Check that the trigger and reaction survived, speech is intelligible, captions match speakers and do not cover the important action. Allow one specific recut. Otherwise hold with a reason. Test a new recording and an uneventful control in addition to the primary demo.
6. **Compare streams.** Find the same mission across two independent playthroughs and reject a louder unrelated recording. Use a recognizable scene plus a matching game cue, not matching wall clocks. Cut one credited story contrasting the reactions. Mark separate runs. If unsure, keep separate highlights. Do not imply one person reacted to the other.
7. **Deliver.** Create the title, caption, credits, privacy setting and exact destination. Store a local preview by default. Build one real publishing adapter for a creator-controlled channel, with permission and platform checks. If no current authorization covers that precise cut, queue it for the creator. Verify a real publication by remote ID and visibility. A queue entry, a simulated receipt or a posted link does not count as publishing a short.

### Integration contract

The implementation team chooses the file layout. This example contract accepts one approved recording per line:

```json
{"id":"stream-a","source":"takes/a.mp4","credit":"Creator A","rights":"process","session":"playthrough-a"}
```

Require exactly these five fields for raw input and apply the private path, size and rights checks in [technical checks](TECHNICAL.md). Resolve relative to the private media root configured by the caller, default .local/media. A trusted approval record is still required. The system calculates the shot times later. Labels from the evaluator never enter the finder.

Two proposed boundaries are findMoments(source, mediaRoot, policy) and renderHighlight(plan, mediaRoot, workDir). The finder returns ranked candidates with an ID, supporting cues and timed shots. It must record the evidence for a quiet moment and the reason it rejected a loud decoy. Each shot records a source ID, start, event and end in seconds. Require 0 ≤ start ≤ event < end ≤ source duration. The render plan adds the shot sequence, source-to-output time mapping, timed captions, crop decisions and credits. Return {outputPath, planPath, reviewStatus} where reviewStatus starts as pending. Store only private relative artifact paths. Use a fresh output folder per operation. Return an empty list and an explicit rejection reason in the journal if nothing qualifies. No fabricated fallback clip.

## How Claude learns the editing style

Claude leads roles 4 through 8. Give the two analysts cleared examples of high-performing clips and comparable ordinary clips. The researcher studies the opening action, how long the viewer waits for context, what makes the payoff understandable and where the ending lands. The editing analyst inspects real frames and listens to the audio, measuring caption changes, gameplay framing, facecam placement, zooms, music levels, pauses and beats. A transcript cannot establish any visual or audio finding.

Each analyst returns a timestamp, observation, possible reason and confidence. Keep source information private. Distinguish observations from performance claims. The director chooses only the principles that serve the new footage. For example, a reference may use silence to build anticipation. In our landing clip, keep the player's real pause instead of adding a sound effect. Do not lift another creator's shots, lines, soundtrack or layout.

## What improves while everyone sleeps

The recurring engineering task is debugging missed highlights and bad edits across a growing set of recordings. A technically valid clip can still start after the punchline. The code improvement must affect what viewers see.

* Before the shift, label independent sessions with setup, action and reaction intervals, speaker attribution, known distractors and no-highlight controls. Separate discovery, development and sealed evaluation sources by session. The finder sees raw recordings only.
* Omega records selected and rejected moments, editorial feedback and failure reasons. The researcher groups failures and isolates a reproducible example. Example hypothesis: relying on the loudest sound drops the lead-in when laughter is delayed.
* Tirion changes one part of the clipping algorithm per experiment in an isolated branch. Start with context lookback, reaction padding, cue weights or duplicate suppression. Limit writes to the selected policy and validate every parameter. Keep generated code, evaluation data and posting authority isolated. Never edit the hidden answers. Keep one control run and version each candidate.
* Freeze the candidate before the evaluator replays baseline and candidate on the same fresh sessions. Compare selected moments and actual rendered clips. Match each detected source event to at most one labeled event from the same session within one second. Use each label at most once. Count each extra detection as a false positive. Count a complete story only if the labeled setup, action and reaction intervals are present and ordered in the final playback. Report counts and denominators for recall, false positives, duplicates, complete stories and elapsed time. Undefined ratios stay unknown.
* For a context experiment, require at least one additional complete story on held-out footage, no lost previously complete story, no drop in event recall and no increase in false positives, duplicates or safety failures. Include a quiet example and loud decoy. No independent labels means no improvement claim. Do not substitute views for proof. Human taste remains a separate review.
* Record rejected candidates too. A winning candidate can run in isolation on later unused footage. Keep a new session aside for each evaluation. Never tune a second candidate on previously revealed test results and report them as unseen. Only recommend a merge after independent checks and a matching Sonar gate. Production remains unchanged until human review. Record pending analysis when no authorized remote writer is available.

## Morning deliverables

For the creator, provide playable shorts, one comparison of separate streamers, source timestamps, credits, rejection reasons and publication receipts or explicit holds. For the developer, show a concrete miss, the original and experimental cut from the same source, the hypothesis, Tirion diff, held-out results, Sonar status, actual overnight timeline and restart evidence. If nothing improved, show why. A report with only frame counts fails this product brief.

## How the two loops connect

1. Trend Scout, Stream Hunter and Context Analyst produce a ranked shortlist. Reference Researcher and Editing Analyst work in parallel on approved examples.
2. Creative Director and Video Editor use both inputs. Quality Auditor sends accepted shorts to Publisher, requests one recut for a fixable issue, or holds an unsafe cut.
3. Research Scientist receives misses, rejected cuts and reliable performance feedback. Software Engineer uses Tirion to propose one fix. Independent Evaluator returns the evidence to the next run. A rejection keeps the previous policy.
4. Omega tracks ownership, timeouts, budgets and restart points. No agent grades its own edits. Publishing and experimentation can proceed independently.

## Twelve responsibilities

Omega orchestrates the workflow. A role only counts as an agent when a real decision, input, output and next action are visible in the log. Model-free tools handle rendering, storage, timers and network delivery. All twelve responsibilities belong to the product. Report which actually ran. Batch shared decisions where appropriate. Full delivery requires both clipping and independent engineering experiments.

| # | Owner and purpose | Input → decision → evidence |
|---|---|---|
| 1 | Trend Scout | Permitted trend sources → rank relevant topics by recency and support → dated links or no signal. |
| 2 | Stream Hunter | Approved recordings, audio, chat if permitted → identify candidates → timed moments and signal sources. Silence is not a rejection. |
| 3 | Context Analyst | Candidates plus surrounding footage → identify setup and outcome → anchor and provenance. Reject unrelated loud reactions. |
| 4 | Claude, Reference Researcher | Cleared examples and comparable ordinary clips → study hook and payoff → timecoded observations. Popularity alone proves no cause. |
| 5 | Claude, Editing Analyst | Actual image, motion and sound → measure cuts, crop, caption timing, silence, audio balance → reusable principles. Mark missing modalities. |
| 6 | Claude, Creative Director | Raw source plus observations → choose original story, target length and sequence → edit plan with reasons. |
| 7 | Claude, Video Editor | Edit plan → create edit decision list for rendering tools → original vertical cut, captions and audio mix. Preserve context and credit. |
| 8 | Claude, Quality Auditor | Watch and listen to rendered cut. Combine independent frame/audio checks and creative review → accept, request bounded recut, or hold with timestamp. |
| 9 | Publisher | Approved hash, title, privacy and destination → verify permission → delivery receipt, queued, held or unknown. Never assume success. |
| 10 | Research Scientist | Missed moments, late starts, duplicates and costs → propose a falsifiable change → reproducer and expected improvement. |
| 11 | Software Engineer | Reproducer and allowed files → invoke Tirion → patch, diff summary and checks. Never edit the scoring process. |
| 12 | Independent Evaluator | Frozen candidate plus previously unseen cases → compare with baselines → reject, hold or recommend. Record evidence, never merge. |

See [technical checks](TECHNICAL.md) for shot validation, recovery, budgets and delivery safety.
