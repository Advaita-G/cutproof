# CutProof | Preserve the moment

**Product contract v1.** Two collaborators. This is a specification, not a list of finished features. [Build order](superpowers/plans/2026-12-20-night-shift.md) · [Rules, tools and scoring](NIGHT_SHIFT.md) · [Agent handoff](../AGENTS.md)

## The promise

A creator chooses a reaction at second eight. The export job says success. Playback starts at second ten. The audience never sees the reaction. The developer maintaining the clipping service has to replay footage, reconstruct the cut, fix the export policy and retest other formats after each change.

Each night CutProof runs that engineering work. It uses the output that viewers actually receive to determine whether an export preserved the selected moment. In the morning a developer can play the failed cut and a corrected version, inspect the change, and reproduce the results. A creator sees only approved cuts.

**Our strongest objection** is that always re-encoding could fix the example without agents. Compare three policies on identical source files. Fast copy can miss the moment. Accurate encode is the safety baseline. The proposed policy must preserve validated cheap copies, repair the misses and hold ambiguous cases. Show actual elapsed time, encoded seconds, bytes and correctness side by side. If the proposal loses, say so. A fallback cut and a code repair are separate outcomes.

## One end-to-end example

1. Select a licensed source and an event anchor. For the public probe use a twelve-second, 30 fps test pattern, five-second keyframe spacing, no B frames. Request [7, 11) seconds with event at 8. The reference has frames 210 through 329, including frame 240.
2. Run the exporter. Inspect actual decoded frames. In the original local reproduction the fast copy returned only 30 of 120 frames. FFmpeg returned success. Keep the observation even if a different build behaves differently.
3. Quality Auditor blocks the cut. Save a source ID, input options, version, missing interval, actual first frame and event evidence. Produce a separately labeled rescue cut when possible.
4. Research Scientist groups related failures and isolates the shortest reproducer. Compare a known good export with the failure. If the issue is corrupt input, hold it. Do not send every bad clip to an editor.
5. Software Engineer passes the failing example to Tirion in a disposable branch. Tirion edits only the policy choosing the export strategy. The evaluator runs the candidate against untouched cases, including one chosen by the judge. Keep the unchanged version available. No live self-modification.
6. Require independent tests, a SonarQube pass on that revision and human review before merging. Show failed experiments and tradeoffs. Replay one input after a real shutdown without duplicating completed work.
7. For an approved export, the publisher records an authorized destination receipt. Test locally by default. Publication is separate from quality scoring.

## Twelve responsibilities

Omega orchestrates the workflow. A role only counts as an agent when a real decision, input, output and next action are visible in the log. Model-free tools handle rendering, storage, timers and network delivery. The minimum engineering release prioritizes roles 8, 10, 11 and 12 with actual Omega agents; every remaining role is a product milestone with its own acceptance check.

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
| 10 | Research Scientist | Recurring failures and costs → propose a falsifiable change → reproducer and expected improvement. |
| 11 | Software Engineer | Reproducer and allowed files → invoke Tirion → patch, diff summary and checks. Never edit the scoring process. |
| 12 | Independent Evaluator | Frozen candidate plus previously unseen cases → compare with baselines → reject, hold or recommend. Record evidence, never merge. |

Creative example: compare two independent, authorized playthroughs of one mission. Identify the event by game cues and scene context. Keep the contrast between the players' reactions. Label separate runs, never imply a shared session. Reject an unrelated third clip even when it is louder. Learn from timing and emphasis without copying footage, captions or music. No public GTA footage is bundled. Use a replay of owned material when streams end.

## Shared interfaces

The intake owner emits one JSON object per line in a private manifest. Times are finite seconds on the decoded source timeline. One record describes one uninterrupted shot.

```json
{"id":"take-01","source":"takes/a.mp4","start":7,"event":8,"end":11,"credit":"Creator A","rights":"process","session":"run-a"}
```

Use unique IDs. Reject unknown rights, duplicate IDs, absolute paths, traversal, symlink escape, non-files, remote protocols, unknown duration and anything outside 0 ≤ start ≤ event < end ≤ source duration. Default rights are denied. Processing permission alone never authorizes publication. The media root, credits, authorization records and footage stay private. Only trusted local files. The synthetic probe uses integer seconds and duration = end minus start. Fractional timestamps require the real adapter, never round silently.

An edit plan is a sequence of shots with source ID, in/out seconds, anchor, crop and optional subtitles. Save a mapping from source time to output time. Bind each approved edit to its media digest. A changed render needs new review. Hashes identify files, not ownership.

For every step append UTC time, run ID, case ID, input digest, revision, role, step, attempt, status, elapsed milliseconds, reason and relative evidence IDs to a journal. No secrets, usernames, raw prompts, full paths or private transcript content. Persist the checkpoint with atomic replacement. Record terminal states including failed, withheld, pending review and uncertain delivery. Store summaries and media separately. Never log a model success when it timed out.

## Verification rules

* Synthetic constant-rate lossless tests compare decoded frame identities in order, frame count and event position. Use unique anchors. Include correct aligned copy, later start, extra preroll, truncated output, invalid input and end-of-file cases. Preserve the fast path when correct. Measure the reference once per source per configuration.
* Real clips need separate checks. Do not compare raw hashes across a resize, overlay or lossy encode. First verify the clean cut using timestamped visual landmarks and matched audio. Verify the rendered output again against the edit plan. For calibration use labeled, cleared examples. Require a retained event within 100 ms, audio landmark within 100 ms of its expected position when sound is present, no missing intended speech or clipped captions. Hold ambiguous matches, missing required media or undecodable output. These are proposed tolerances to validate, not measurements.
* Keep evaluation cases and scoring code out of the repair workspace. Split by source session, never adjacent windows from one session. Freeze the candidate before the independent set. Include an aligned positive, an off-boundary failure, an invalid negative and a novel boundary. New failures require fresh untouched cases on the next attempt. No test removal, training on hidden cases, changing gates, discarding slow cases or substituting fabricated metrics.
* A proposal must restore a known failure, pass every safety check, retain correct copy decisions, and reduce encoded seconds versus always encoding on a mixed workload. Record per-case times and median for repeated comparisons. Never claim a speedup from fewer encoded seconds alone. Cap one repair and one retry per failure class per shift. Hold regressions for human review.
* Constrain generated changes to a small declarative policy under src/policy/. Allow only a validated choice of copy or accurate encode from known conditions. Reject arbitrary commands, extra files and symlinks. No credentials in the experiment workspace. Run candidate evaluation separately from authorized Sonar analysis. If isolation cannot be enforced, keep the patch for manual review.
* Save distinct receipts for expensive work and side effects. On restart compare source, rules and revision. Resume the last unfinished node, reuse finished outputs once, invalidate changed inputs and downstream results. A pending upload with no reliable receipt stays unknown. Never blindly upload twice.

## Overnight contract

Run a fixed revision on an available, authorized low-load worker. One render at a time, one encoder thread, finite model budget, bounded disk and per-step timeouts. No paid overages. Use genuinely different jobs across times, formats and sessions for at least six uninterrupted hours. Preflight capacity and a short run. Log wait periods honestly. Do not count an abandoned job, idle timer or loop over an unchanged file as useful work. If a service fails, log and isolate affected jobs. Continue independent work within budget. Keep the crash test separate.

Morning report: UTC start/end and elapsed time, revision, scheduled/completed/failed/held jobs, source classes, accepted/rejected experiments, before/after playback links when cleared, proof of saved work, Sonar status and one next action. Separate automated fallback, candidate patch, reviewed change and published content. Never describe a local result as deployed.

## Teammate contract | intake and evaluation

These limits are design choices for the sprint. The shared boundary is an ES module in each assigned directory. Use Node built-ins and existing executables. No servers or downloaded footage are needed.

**readManifest(manifestPath, mediaRoot)** accepts a trusted local manifest path and a private read-only media directory under .local/. UTF-8 JSONL, at most 1 MiB, 100 records, one object per nonempty line. Reject empty batches. Require exactly eight fields in every record (id, source, start, event, end, credit, rights, session). No extra fields. IDs and session are case-sensitive ASCII letters, digits, underscore or hyphen, 1 to 64 characters. Credit is trimmed nonempty text up to 120 characters without control characters. Rights must be the string process. Require a human-approved input list. A string in an untrusted file does not grant rights.

Use a slash-separated relative source up to 512 characters with mp4, mov, mkv or webm extension. Forbid empty segments, dot segments, backslashes, control characters and URI schemes. Resolve real paths under the media root with a component-aware check. Probe only trusted regular files, no links outside the root. Pass the absolute path in a subprocess argument array with local file protocols only. Use ffprobe JSON, 10 second limit and 1 MiB output cap per file. Require a video stream and finite positive duration. Validate start, event, end as finite JSON numbers against that duration. A rejected record rejects the whole batch with a stable reason code and 1-based line number (zero for file failures). Do not echo private paths or raw content. No exports, network, delivery or partial output during validation. Test both literal examples with generated files and assert all eight fields round-trip. Test replacing a validated source before export.

On success return an array of the original eight fields in order, preserving fractional seconds and relative paths. No absolute paths in results. For a twelve-second file this line returns the same object inside a one-element array.

```json
{"id":"b_1","source":"takes/b.mp4","start":1.25,"event":2.5,"end":4.75,"credit":"Creator B","rights":"process","session":"run-b"}
```

**Owner export handoff.** Add src/export/index.mjs, exporting async exportCase(record, mediaRoot, workDir, strategy, approvedSha256). At intake the owner snapshots each cleared file in private read-only storage and records its SHA-256 separately against the run ID and record ID. The owner passes that trusted lowercase hex digest as the fifth argument. Resolve the snapshot, verify the exact bytes before use and refuse a missing digest or a replaced source, even a valid file with the same name. The independent evaluator must use the same verified snapshot. Use an isolated, exclusive work directory for this case. Return {outputPath, strategy, elapsedMs, outputBytes} locally. Keep absolute paths private. Start with copy and accurate strategies on unmodified constant-rate video. No rounding to whole seconds. Do not use the synthetic generator as this adapter. Add one end-to-end test using the fractional example.

**evaluateCase(record, outputPath, mediaRoot)** reads the original and result independently. Return the six fields in task 2A, with a short machine-readable reason and no raw content. For zero-origin constant-rate video define first = ceil(start × fps), stop = ceil(end × fps), target = ceil(event × fps). Compare timestamps as rational numbers. The window is [first, stop). Hold if target falls outside. expectedFrames = stop minus first. actualFrames counts decoded frames. An event must have a unique matching source and output anchor. offsetMs = 1000 × (observed output index minus (target minus first)) / fps. A positive offset means the anchor is late. Missing unique source event in a decodable result is fail with eventKept false and null offset. Repeated or ambiguous anchors, unreadable inputs and unsupported formats are hold with null unknown fields. A known mismatch is fail even when an optional statistic is null. A pass requires exact sequence, counts and zero offset. At 30 fps the fractional example has 105 frames and the event index is 37. Tests must include a same-length wrong cut and duplicate visual anchors. Keep the oracle separate from candidate code.

Only technical fidelity can be evaluated in the silent probe. Role 8 can issue a creative decision only after actual audiovisual review. The initial test profile is explicitly video-only with no expected soundtrack. Never certify an audio-bearing creator clip from this profile. Real edits need the separate calibrated review above. A missing required track is a hold. The unrelated loud decoy belongs to context and creative review.

## Recovery, release and capacity tests

**R1.** Choose one local writer per run using an OS-released exclusive lock on a single host, such as a SQLite transaction on a dedicated lock database. A second worker must refuse the same ID. Use an operation ID derived from run, case, input digest, code revision and stage. Record intent before doing work. Write results and their receipt (operation ID and output digest) in a temporary directory, flush, then atomically rename that directory on the same volume. Append journal outcome and atomically replace the Omega checkpoint last. A completed operation has a valid durable receipt. On restart reconcile receipts against the journal and checkpoint. Verify file digests before reuse. Run only unfinished local steps, never a completed one. Keep per-case paths instead of overwriting a prior render. Quarantine conflicting receipts.

**R2.** Target commands after milestone 1B are `npm run demo -- --run judge-1` to start and `npm run demo -- --resume judge-1` to resume in a new terminal. Print PID, step and run ID. A judge can stop the entire program during an active step, then use the second command with no surviving parent. Also implement `npm run crash` for a repeatable real process kill after receipt commit before checkpoint. Both paths must show one completed inspection, one saved output per operation, no repeated completed call and an identical result to a clean run. A changed source or revision must instead mark the old proposal stale.

**R3.** For external actions persist intent and a unique ID before sending. Reconcile by remote ID or verified remote state. If status is unknown, hold for review. Test timeout after acceptance. Approval covers creator permissions, rendered digest, exact destination account, title, credit, visibility and expiry. Check revocation before dispatch. Test changed privacy and revoked permission. A local adapter never reports a public post.

**G1.** Owner approval is required before enabling any remote writer. By default finish at pending review. Where separately authorized, a narrowly scoped publisher validates only the frozen allowed policy diff, verifies its parent and tree, then creates the candidate branch and PR. Never run candidate code with credentials. Omega reads the trusted Sonar result on that exact SHA, rejects stale green or failed checks, and routes actual findings to Tirion for a bounded correction. Repeat local evaluation before a new analysis. No manual answers during the qualifying run. If the remote step is unavailable disclose that the full integration remains unproven.

**S1.** Team-selected starting budget: one host, no concurrent renders, one model call at a time, 90 seconds per media tool, five minutes per agent, maximum 100 model calls, 2 GiB working-output cap and zero paid overages. Check available plan allowance and disk first. Use a 26-job inventory at offsets 0 through 375 minutes inclusive at 15-minute intervals. Include at least two distinct source sessions, prevalidated controls, unique case digests and a separate holdout set. Vary real inputs or encode settings and anchor positions, never only IDs. Record the actual workload mix. Every job must create attributable evidence. No overlapping runs. Stop scheduling at the budget boundary, report unfinished work and never count a failed or shortened run as proof. First rehearse a service timeout followed by an independent healthy job. A real continuous run must survive on its own, with its own journal. The mandatory crash demonstration uses a different run ID. Extra practice runs are optional.

Public export is explicit. Allowlist run ID, pseudonymous case IDs, UTC times, source class, stage, counters, outcomes, commit, gate and short reviewed reason codes. Preserve sequence and failures. Keep the private journal and redact a copy only. Never change event times or publish authorization records.

## Required acceptance refinements

**Playback timing.** For the synthetic profile also compare decoded presentation timestamps, time base converted to seconds, nominal and observed frame rate and presentation duration. Require the exact source rational frame rate without gaps. Require zero origin and each timestamp within one output time-base tick of its expected time, with a tick smaller than half a frame. Reject nonzero origin and a 30 fps sequence retimed to 15 fps even when hashes and frame counts match. A missing timing record is a hold. The starter probe alone does not make this assessment.

**Model budget.** Two scheduled agent decisions per case (inspection and investigation) reserve 52 calls. Route only novel, reproducible failures to engineering. Reserve up to 48 further calls including retries, evaluation and every underlying Tirion model request. Track provider usage as well as Omega steps. Enforce per-session limits before launching a worker. Never assume one Tirion invocation means one request. If metering or a no-overage guarantee is unavailable, hold the provider work and use a verified budgeted host before attempting qualification. Prove the headless edit, isolation, exact candidate gate and resource ceilings in a short preflight.

**Creative acceptance.** Where the creator lane runs, provide each analyst a rights-cleared reference and a comparable control. Record source ID, time span, observed sound and visual action, editorial principle and uncertainty. The director states what will change in the original cut. A reviewer plays the final result with audio at normal speed, then checks muted captions and facecam cropping at phone size. Require both the setup and payoff, accurate speaker attribution, legible unobstructed captions and no invented shared session. Reject missing credits, unsupported music or unreviewed transformations. Allow one creative recut, then hold. No release based on a self-rating.
