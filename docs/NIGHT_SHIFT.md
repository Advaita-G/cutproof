# Qualification and judge checklist

[Event and FAQ](https://www.wemakedevs.org/hackathons/nightshift) · [Rules](https://www.wemakedevs.org/hackathons/nightshift/rules) · [Schedule](https://www.wemakedevs.org/hackathons/nightshift/schedule) · [Tools](https://www.wemakedevs.org/hackathons/nightshift/resources) · [Panel](https://www.wemakedevs.org/hackathons/nightshift/judges)

**Deadline** Wednesday Dec 23, 2026 at 11:59 PM IST, 18:29 UTC, 10:29 AM Pacific. Aim to finish by Dec 22 Pacific. These are acceptance checks. Only attach evidence that someone verified.

## What the judges should be able to challenge

A montage alone would be a weak entry for a developer hackathon. Give the judge a new authorized recording with no chosen timestamps. Ask them to compare the two cuts and inspect which algorithm change recovered the setup. Then let them kill the process and check that it resumes without making duplicate posts. The video is the product, and the experiment is the proof of engineering.

## Eligibility before points

- [ ] Both people individually registered on WeMakeDevs, same team, only one team per person. Up to four people. Work on personal equipment and time. No employer data, secrets or code.
- [ ] Fresh project code, agents and SonarQube project within Dec 17 00:01 through Dec 23 23:59 IST. Use licensed inputs and disclose dependencies. No fabricated logs, staged demos or recycled entries.
- [ ] Public GitHub repo, license, setup and actual commands in README. List every AI tool and what it did. Check from a clean clone.
- [ ] Tirion is the primary builder from first implementation through repairs. At least two real agents execute through Omega. Verify non-scripted decision handoffs.
- [ ] SonarQube Cloud project created within the event window and link visible to judges. Event quality gate passes on the final main commit with real code. Never weaken the gate.
- [ ] One continuous autonomous run of at least six hours. Publish a reviewed timestamped record in the public repo as `evidence/runs/shift-<id>.jsonl`. Keep raw workspaces private. Preserve failures and disclose redactions.
- [ ] Separate real pull-the-plug proof. Demonstrate stop during work and resume without repeating finished steps. Provide the command for judges.
- [ ] Accessible demo video at most 180 seconds. Open submitted links signed out. Complete Tirion and Omega feedback including limitations. Submit repo, Sonar link, log, demo and feedback via event page. Save confirmation privately.

## What 100 points require

| Scored by | Points | Evidence a judge can challenge | What loses the case |
|---|---:|---|---|
| Sonar | 25 | Tirion planning and building real code, a visible Sonar issue and correction, main gate link with revision | Merely attaching Sonar to a minimal repo |
| Future AGI | 25 | Omega agent decisions and handoffs, saved state, readable long run, real restart with completed counts unchanged | An orchestrator that starts over or just runs timers |
| Both sponsors | 20 | Omega sends every code edit to Tirion, consumes actual Sonar results and blocks unverified changes. Include a rejected experiment | A manual copy-paste loop outside Omega |
| WeMakeDevs | 20 | Find a missed setup, show the actual recut, compare unseen sessions, reject a loud distractor and hold uncertain posts | A generic highlight reel or self-awarded quality score |
| WeMakeDevs | 10 | Clear recording of the running system, the cut before and after, evidence and restart within three minutes | Staged sequence, hidden logs or missing tool proof |

WeMakeDevs checks eligibility and shortlists. Integration breaks ties. Finalists may face a judge-run restart. The morning report and social posts are separate bonuses. Neither replaces qualification. No score is guaranteed.

**Judge connection.** [Panelist Rohit Ghumare](https://rohitghumare.com/blog/composable-agent-runtime/) describes version checks and avoiding duplicate actions after crashes. Demonstrate a stale patch withheld after a source edit, plus the simpler unchanged restart first. This is a public engineering connection, not an endorsement or confirmed assignment. Use official Q&A for questions, never ask for favorable treatment.

## How to use the required tools

1. Install Node 22.18 or later, Git and FFmpeg with libx264. Check node --version, ffmpeg -version and ffprobe -version. After the builder commits a lockfile and test script, verify npm ci and npm test in a clean clone. This spec contains no runnable app. Use rights-cleared test inputs.
2. Install [Tirion](https://www.tirioncode.com/reference/getting-started/quickstart/) from the official site. Run `tirion --version` and `tirion doctor`. Each teammate connects their own approved plan or local model. Open `tirion` from repo root. Use `/plan` to describe the acceptance test, then `/build` for tests and code. Record real build footage now. Save a scrubbed summary of version, prompt intent, changes, tests and commit. Do not publish private transcripts or credentials.
3. During implementation pin an official npm release of `@future-agi/omega-core`. Add `@future-agi/omega-sdk` or `@future-agi/omega-memory` at the matching release through Tirion if needed. Use the published scope, not the monorepo's internal imports. See [Omega examples](https://github.com/future-agi/omega/tree/main/examples/cookbook) 39 for atomic checkpoint/resume, 41 for scheduling, 46 for agent decisions and 52 for supervising a command. Configure a real approved model for the shift. A scripted provider may support unit tests only.
4. In the isolated worker, send bounded evidence and the proposed change over stdin to [Tirion headless](https://www.tirioncode.com/reference/automate/headless/) with `tirion --mode build --prompt - --format result-json --prompt-permission-mode fail-on-ask`. No shell interpolation. Require exit 0 and completed outcome, inspect actual diff and independently test. Never auto-approve permissions or pay for extra usage. A denial or budget cap is a logged hold.
5. Owner imports only this repo into [SonarQube Cloud](https://docs.sonarsource.com/sonarqube-cloud/discovering-sonarcloud/integration-with-devops-platforms/github) through GitHub during the event. Use the event's assigned gate. Record actual project key, region, project URL and main SHA. Use automatic analysis if supported or the official CI analysis, never conflicting modes. An owner must grant any app permissions. Store required tokens in an approved secret store only. In Tirion use `/config vortex` for the correct public project where available. [Vortex](https://www.tirioncode.com/docs/vortex/) in-session checks alone do not prove a cloud pass.
6. Analyze candidate PRs separately. Confirm the trusted Sonar check is finished for the current immutable head SHA and matches the expected project. Treat pending, missing, failed, stale or inaccessible checks as blocked. Feed issue rule, file, line and message back to Tirion. After a correction, repeat tests and wait for a fresh analysis. An owner reviews a green candidate. Verify main again after any merge. No exposure of merge or publish credentials to a repair agent.

## Rehearsal

Follow the [organizer's guidance](https://www.wemakedevs.org/blogs/how-to-build-agents-that-pick-up-after-a-crash). Save the six-hour evidence separately from the crash test. Aim for 165 seconds total.

| Seconds | Actual evidence |
|---|---|
| 0 to 15 | Untrimmed streams, automatic selection and the finished comparison short |
| 15 to 40 | Tirion building, Omega locating the missing setup and handing off the failure |
| 40 to 105 | Kill the working process, restart, show same job ID, next step and unchanged completed counters |
| 105 to 140 | Play old and new cuts, show held-out results, a rejected edit and main gate |
| 140 to 165 | UTC endpoints, morning report, delivery state and replay instructions |

## Final evidence audit

Follow the event Code of Conduct. Operate on a real repository you are authorized to test, such as this team's own sample clipping service. Never change the assigned gate. All numeric quality thresholds and operational budgets in the product spec are proposed team choices. During the six-hour window even answering an agent counts as intervening. Keep building sessions, qualifying run and crash drill separate.

Before submission inspect the actual signed-out repository. Verify the published JSONL is tracked at the path linked in README, count the real UTC interval, check failures against the original journal and verify the final gate again after adding evidence. Ensure tool footage includes a genuine correction. If a failure never occurred, do not manufacture one.
