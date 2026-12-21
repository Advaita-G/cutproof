# CutProof

**Connect your channels once. CutProof finds the streams, posts the shorts and learns from each channel’s audience.**

CutProof is a proposed AI system for running gaming channels. It finds popular and fast-growing streams across public listings without a creator list. It checks which replays it can use, downloads them with yt-dlp, finds highlights and edits original vertical videos. It can bring together several creators’ reactions to the same moment. The AI schedules and publishes credited shorts across every connected channel within its permissions. Nobody needs to supply a URL, pick a clip or press Publish for routine posts.

**Learning from published shorts is a core feature.** If one short gets 10,000 views and another gets 30,000, CutProof investigates where viewers dropped off, tests a specific change on future posts and remembers what worked for that channel. [See the channel learning cycle](docs/PROJECT.md#how-each-channel-learns).

**Specification only.** Smarin’s team takes over implementation from here. This repository does not claim a working product, a qualifying run or a submission.

## What the first demo should show

Three streamers are playing independently. Two attempt the same stunt. One confidently predicts a perfect landing, crashes and goes silent. The other somehow lands it. A third streamer is shouting about something else.

CutProof finds the two matching attempts, ignores the louder distraction and cuts a short that lets the viewer hear the prediction before seeing the landing. It labels each playthrough, times the captions to the dialogue and credits both creators. The viewer can open the original moments to check the edit.

## Why it fits Night Shift

A clipping engine can capture a laugh while missing the joke. Developers normally have to find that failure, change the algorithm and replay other streams to see what the change broke.

**That recurring engineering work is the night shift.** While the creator sleeps, Omega agents investigate bad cuts. Tirion changes the selection or editing logic in isolation. An independent evaluator compares both versions on unseen recordings. SonarQube checks the change. A failed experiment stays out of production.

In the morning the creator gets playable shorts and delivery receipts. The developer gets a before-and-after comparison, the proposed change and evidence for keeping or rejecting it.

## Handoff

1. [Product spec and all 12 agents](docs/PROJECT.md) covers discovery, Claude-led creative production, publishing and overnight improvement.
2. [Technical acceptance tests](docs/TECHNICAL.md) define what must work, including a quiet reaction, a false match and a crash mid-job.
3. [Night Shift requirements and all 100 points](docs/NIGHT_SHIFT.md) explains how to use Tirion, Omega and SonarQube and what the judges can verify.

[MIT license](LICENSE) · [Official event](https://www.wemakedevs.org/hackathons/nightshift)
