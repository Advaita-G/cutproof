# CutProof implementation plan

**Goal** Detect a lost moment, prove an independently tested repair and resume interrupted work without duplication.
**Architecture** Local media tools feed Omega agents. The candidate workspace has neither test answers nor publishing authority.
**Tech stack** Node, FFmpeg, Tirion, Omega, SonarQube Cloud.
**Spec** [Team contract](../../PROJECT.md) · [Submission checks](../../NIGHT_SHIFT.md)

Only the local media probe is currently implemented. The commands below are target interfaces until verified and moved to README. Each teammate works from the public repo on their own branch after their review.

| Order | Owner and locations | Deliverable and acceptance |
|---|---|---|
| 0 | Both | Independent teammate spec review first, register, verify clean clone and Tirion, owner connects Sonar. Preserve build evidence. |
| 1A | Teammate, src/intake/ and test/intake/ | Read local JSONL. Export async readManifest(manifestPath, mediaRoot) from src/intake/index.mjs. Return validated records in file order. Reject invalid batch before side effects. Resolve duration with ffprobe. Cover missing media, traversal, symlink escape, duplicate IDs, missing consent, invalid anchors, mixed rates and fractional windows. Use temporary generated fixtures. No external APIs. |
| 1B | Owner, src/export/, src/workflow/, src/main.mjs and test/workflow/ | Implement exportCase from the team contract. Wire real Omega inspector and investigator to the media probe. Log actual decisions and a failure case. Implement npm run demo and npm run crash. Exercise R1 and R2, including a full exit and a crash between durable receipt and checkpoint. Automated test parent verifies original PID exited, next node resumes from disk, no finished work repeats. Repeat after editing an input and prove stale output withheld. |
| 2A | Teammate, src/evaluation/ and test/evaluation/ | Build independent controls. Export async evaluateCase(record, outputPath, mediaRoot) from src/evaluation/index.mjs returning {status, reason, expectedFrames, actualFrames, eventKept, offsetMs}. Use pass, fail or hold. Follow the fail versus hold rules in the teammate contract. Start with unmodified constant-rate synthetic windows. Return hold on unsupported formats. Keep hidden evidence separate. |
| 2B | Owner, src/repair/, src/policy/ and test/repair/ | Omega routes one failure to Tirion. Quarantine unsafe diffs. Verifier compares strategies. Connect to trusted Sonar status. A failed candidate cannot change the baseline. No automatic merge. |
| 3 | Both after integration | npm run shift starts a new run ID and journal under runs/. Use one available authorized machine, no intensive local workloads on owner's Mac. Run bounded jobs every 15 minutes through at least 6h 15m. Separate case IDs and real timestamps. Verify no manual intervention. Record interruptions honestly and restart qualification on a new ID if necessary. |
| 4 | Claude creative work, team review | Where cleared footage permits, test matched events and a decoy, creative editing, playback and audio. Exercise delivery adapter locally including uncertain receipts. No live posting without additional permission. |
| 5 | Owner with teammate | Re-run from clean clone, inspect main gate, curate a public redacted journal and report, verify demo and feedback, submit before deadline. |

**Dependencies** Start 1A and 1B independently. 2A depends on 1A. Use the synthetic probe for 2B until 2A lands. Start the qualifying run only after the actual agents, persisted handoff and real checks work. If time gets tight, cut live connectors and extra creative variants first. Never substitute sleeps or replayed logs for the run.

**Handoff format** One PR per milestone. State base and head, Tirion work, commands and outcomes, artifact links, known gaps, Sonar status with SHA and next step. The owner controls shared package files and the final integration. Use the same Node and FFmpeg versions when comparing results.
