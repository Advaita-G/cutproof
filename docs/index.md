# CutProof build plan

**Connect your channels once.** CutProof finds full stream replays, turns good moments into shorts, posts them and uses audience response to decide what to try next. You don't need to paste a link, pick a clip, mark timestamps or press Publish.

This is the implementation plan. The local site serves the documentation; it does not operate any accounts.

## One night on a gaming channel

Connect each destination and set visibility and posting limits. The AI finds creators on its own. You don't have to maintain a list of streamers.

1. **Find what's popular right now.** Trend Scout tracks which games, creators and streams are gaining viewers fastest across public charts and search results. Stream Hunter ranks full replays by recent view growth, audience size and engagement. A breakout creator can beat a familiar name. The AI checks reuse rights after ranking, skips anything it can't use and downloads the next suitable replay with `yt-dlp`.
2. **Find the story.** In a GTA replay, a player promises a perfect landing, misses, freezes and laughs. An earlier joke is louder. The AI checks the picture, speech, sound and surrounding action to distinguish the two. It keeps the prediction and the silent pause. Laughter alone would leave viewers guessing.
3. **Make the short.** The director plans the cut. The editor frames gameplay and facecam for portrait video, times captions to speech and credits the creator. A separate reviewer watches and listens. It can accept the result, request one specific recut or hold it with a reason.
4. **Publish automatically.** The AI chooses a destination and slot on that channel's calendar, writes the title and caption, and rechecks authorization before sending. It confirms the remote post ID and visibility. If a request times out, it checks whether the post exists before trying again. Other channels keep running.
5. **Measure the result.** Tie every published short to its source, cut, opening, posting slot and channel strategy. Revisit it at fixed ages. Tonight's new post may still be waiting for data while older posts guide tomorrow's edits.

If nothing is worth posting, leave the slot empty. If a platform requires account-owner action or rights have changed, hold the affected post and explain why.

## How the AI learns from 10k vs 30k views

Suppose two similar shorts on the same channel reached these numbers after 24 hours, with comparable exposure:

| Evidence | Short A | Short B |
| --- | --- | --- |
| Views | 10,000 | 30,000 |
| Still watching at three seconds | 45% | 75% |
| Opening | Four seconds of loading screen | Player predicts a perfect landing |

**What was missing?** Viewers of A had no reason to care about the landing before many of them left. That's a hypothesis based on playback and retention, not a conclusion from views alone. If B instead received three times the exposure with similar retention, investigate distribution first.

**What changes next?** Test opening on the prediction across comparable future shorts. Alternate with the usual opening, balance posting times and keep other editing choices stable. Set the sample size and time window before the test. Compare early retention, then check completion and story quality. Missing data stays unknown.

**What sticks?** Keep the change in that channel's playbook only if the gain repeats without hurting the rest of the story. Revert a loss or defer an inconclusive result. Record which posts used each version. Run separate tests for topics, pacing, captions and posting times. A win on one channel is a hypothesis for another.

## Build order and release checks

| Phase | What to build | Ready when |
| --- | --- | --- |
| 1. Discovery | Track public trends, rank streams and download full replays | With no creator list or links, find a rising stream, explain its rank and process its replay only once. |
| 2. First short | Moment detection, context selection, portrait rendering and playback review | The landing story plays in order, the loud decoy is rejected and an uneventful replay yields no clip. |
| 3. More sources | Match events across independent playthroughs | Two credited perspectives show the same mission without implying the players reacted to each other. Uncertain matches stay separate. |
| 4. Channel operations | Per-channel calendars, automatic delivery, receipts and recovery | In a test destination, a timeout and restart produce one verified post, not two. Revoking one channel's authorization leaves the others running. |
| 5. Audience learning | Analytics snapshots, comparison groups, experiments and versioned playbooks | Trace one observed gap to a test, a keep/revert/defer decision and the strategy used on a later post. |
| 6. Overnight engineering | Isolated algorithm experiments and independent evaluation | Show a reproducible miss, before-and-after playback, results on unseen sessions and a reason to recommend or reject the change. |

Omega coordinates the phases, records decisions and resumes interrupted work within the run budget. Start with completed replays. Live capture comes later, after the replay workflow is reliable.

## What you see in the morning

**For each channel:** playable shorts, links back to source moments, verified posts, upcoming slots and any holds. Each performance finding shows what differed, what remains uncertain and what the AI will try next.

**For the development team:** if the editor repeatedly misses setups, Tirion can test a longer lookback in isolation. An independent evaluator compares both versions on unseen recordings. Channel strategy can adapt automatically, but production code still requires independent evidence, a matching Sonar check and human review.

## Detailed specifications

* [Workflow and agents](PROJECT.md) — the twelve roles, download command and recording format.
* [Acceptance tests](TECHNICAL.md) — how to verify discovery, rendering, publishing, learning and recovery.
* [Night Shift](NIGHT_SHIFT.md) — how to score overnight engineering experiments.
