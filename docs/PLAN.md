# CutProof plan: overnight stream clipping

**Plan only. Nothing here is built yet.**

## The idea

CutProof turns long streams into short vertical clips overnight, and gets better at it while we sleep. In the morning there is a folder of finished clips, plus a tested fix for something the clipper got wrong.

The clips are the output. The nightly job is the developer chore: find the clips that came out badly, work out why, fix the clipping code, and prove the fix didn't break anything else.

## What happens each night

1. **Find moments.** Scan each full stream recording using speech, sound, on-screen action, and chat when available. Nobody supplies timestamps.
2. **Make clips.** Cut a vertical video that keeps the setup, the moment, and the reaction. Add captions and credit the streamer.
3. **Catch bad cuts.** Flag clips that start after the setup, end before the reaction, repeat a moment, or cover the action with captions.
4. **Fix the clipper.** Pick one repeated mistake and have Tirion change the clipping code on a separate branch.
5. **Check the fix.** Run the old and new versions on recordings that weren't used to make the fix. SonarQube checks the code. A fix that fails either check is rejected and logged.
6. **Write the morning report.** Show the new clips, a before-and-after of the fix, what failed, and what needs a person.

## The four agents

Omega runs the agents, saves their progress, and passes work between them.

| Agent | Job | Hands off |
|---|---|---|
| Clipper | Finds moments and makes the clips | Clips, with the reason each moment was picked |
| Reviewer | Watches finished clips and flags bad cuts | A specific mistake, with an example |
| Fixer | Sends the mistake to Tirion for one code change | A branch with the change |
| Checker | Compares old and new versions, then reads the SonarQube result | Keep or reject, with evidence |

The Checker never edits code, and the Fixer never approves its own work. A person does the final merge.

[PROJECT.md](PROJECT.md) describes a larger 12-role version. This plan is the smaller version to build first.

## First version

- Works on full recordings. Live clipping comes later.
- Saves clips to a folder for review.
- Posting to one YouTube channel is optional, after someone approves the clip. More accounts and platforms come later.
- View counts are nice to have. They are not how we measure whether a fix worked.

**Not covered here:** how recordings get into the system. This plan starts once a recording is available.

## What Night Shift requires

- [ ] Everyone on the team is registered.
- [ ] Tirion is the main tool used to build the code. Other AI tools are listed in the README.
- [ ] The agents run on Omega, which needs Node 22.18 or later.
- [ ] The SonarQube Cloud gate passes on `main`, with the gate unchanged.
- [ ] One run of at least six hours with nobody touching it, including answering questions.
- [ ] A timestamped log of that run in `runs/`. `.gitignore` currently excludes that folder, so this needs fixing.
- [ ] A separate test where we kill the program mid-job and it resumes without redoing finished work.
- [ ] A demo video of three minutes or less showing Tirion, the agents, and the restart test.
- [ ] Tirion and Omega feedback, submitted with the project.

See [NIGHT_SHIFT.md](NIGHT_SHIFT.md) for scoring and [TECHNICAL.md](TECHNICAL.md) for detailed checks.

## Order of work

1. Set up Tirion, Omega, and SonarQube Cloud, and confirm each one works.
2. Get one recording to one good clip.
3. Add the Reviewer, then the Fixer and Checker.
4. Test the restart.
5. Start the six-hour run by Tuesday evening, December 22, Pacific time.
6. Record the demo and submit before **Wednesday, December 23, 10:29 AM Pacific** (11:59 PM IST).
