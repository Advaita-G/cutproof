# Acceptance tests for the overnight clipper

[Product spec](PROJECT.md) · [Official requirements and judging](NIGHT_SHIFT.md)

These are proposed checks for the implementation team. No test result is claimed here.

## 1. Find a highlight without being told where it is

Start from an untrimmed, rights-cleared recording. Supply only id, source, credit, rights and session as in the product spec. Keep answer timestamps in the evaluator's private data. Reject duplicate IDs, unknown consent, absolute or escaping paths, remote file protocols, unsupported or unreadable inputs and media without a valid duration. Keep inputs private. A manifest field alone cannot grant permission.

| Trial | What must happen |
|---|---|
| Delayed laughter | The first cut includes the prediction, stunt and reaction. The investigator flags a cut beginning at the laugh alone. |
| Silent reaction | The selection uses visual evidence even without an audio peak. |
| Loud decoy | An unrelated shout does not enter the comparison edit. |
| Two independent playthroughs | Match the game event, label separate attempts and keep attribution through every cut. |
| Overlapping live chunks | A moment spanning the boundary appears once. After reconnect, preserve source time and deduplicate overlap. |
| No interesting event | Return no highlight with a reason. Do not invent one to fill a quota. |

Prove the first edit with a local replay. Then exercise the authorized live adapter separately. Record source type and elapsed processing time. Never represent a replay as a live stream.

## 2. Deliver a short someone can actually watch

Play the final MP4 with audio at normal speed. Check it again muted at phone size. Verify that the setup comes before the payoff, speech matches the attributed person, cuts keep the important action visible and the captions are readable. Reject music without rights and any edit that changes the meaning of a reaction.

Check the actual decoded timeline against the edit plan. A technically successful command can still remove the moment. Use source and output landmarks, allowing 100 ms of drift as an initial tolerance. Hold ambiguous matches, silent output where speech was expected, duplicated segments, cropped captions and retimed footage. Check final playback after rendering. Raw frame identity is appropriate only for lossless controls.

## 3. Demonstrate learning on new footage

Before the run, a human labels independent recordings. Include a quiet success, a loud distraction and a case where the laugh is several seconds after its cause. Split by session. Freeze labels and the definition of a complete story. Score exactly the same sealed sessions under the unchanged engine and a frozen candidate.

For example, the original algorithm might start two seconds before every laugh. The researcher can propose detecting the last complete line of dialogue and the action that triggered the laugh. Tirion changes the clipping policy. The evaluator checks whether the new cut includes the missing setup without drowning the story in irrelevant lead-in. Use the [product decision rule](PROJECT.md#what-improves-while-everyone-sleeps). Do not force a win.

Keep credentials, publishing permissions, test answers and evaluation code outside the repair workspace. Restrict proposed changes to the permitted clipping policy. Bound lookback and padding and reject candidates that return an entire recording. Freeze the revision, run independent tests, then require Sonar analysis on that exact change. Hold stale, missing or failing results. Never let a model merge its own patch. An experimental recut is not a production deployment.

## 4. Show what ran overnight

Use an approved host with enough capacity. Before the shift, time a short trial including transcription, multimedia review, rendering and one headless Tirion edit. Set finite cost, storage and retry limits. Use only authorized plan capacity with no paid overages. Run the real Omega workflow for at least six continuous hours without answering prompts. Process distinct authorized footage and real experiments. Do not pad elapsed time with an idle loop. If a stream ends, continue with the separate approved backlog and log the switch.

Record UTC time, run and case ID, source digest, stage, agent, decision, elapsed time, revision, attempt and output receipt. Preserve failures. Keep original logs private, publish an explicit reviewed copy that removes sensitive details without changing times or outcomes. Record which roles actually executed.

**Crash test in a separate run.** Stop during active work after discovery has been saved. Restart in a new process. Verify that the same job resumes from the next unfinished step. Repeat immediately after a result was written but before its checkpoint. Use one writer per run, atomic result receipts and digest checks. Invalidate stale results when inputs or policy change. Make the replay command available to judges.

## 5. Prove delivery without duplicate posts

A creator explicitly approves the exact cut, channel, visibility, title, credits and rights. Check revocation before sending. Keep the publisher isolated from the repair agent. Publish only to a permitted destination with current authorization and platform controls. When a platform requires per-post interaction, keep clips queued until that step is complete. The overnight workflow must continue on independent jobs.

Save the intended operation before contacting the platform. On confirmed delivery, persist the remote ID and verify visibility. Simulate a lost response after acceptance. On restart reconcile the remote receipt. If the result is uncertain, hold it for human review. Never blindly retry. Recheck approval after an edit or destination change.

The morning report separates verified posts, private previews, withheld clips and unknown deliveries. It includes the original and candidate cuts, rejected hypotheses, measured counts on unseen footage, the exact quality gate status and one action a developer should take next.
