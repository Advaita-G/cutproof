# Implementation evidence

Dec 20, 2026 Pacific. Tirion CLI 0.5.0.983 through Claude Sonnet 5.5 on the Claude plan. Codex coordinated the probe. No live footage.

* An initial local-model session was stopped before any edits. It is not counted as a build.
* The first Claude-backed Tirion build wrote package.json, test/media.test.mjs and src/media.mjs. It ended on a permission denial. No permissions were broadened. Independent local verification found 4 passing tests and one incorrect expectation. Input seeking with timestamp reset disabled had kept the exact range on this system.
* A second Tirion build completed. It distinguished the make_zero timestamp reset case, limited encoder threads and removed scripts for future features. The independent Node run passed all five tests. This is setup evidence only. Record separate video evidence of future Tirion work.
* Evidence from comparable experiments should name versions and settings. No prediction about every FFmpeg build or every container is implied.

Add a new entry per implementation PR with commit, Tirion scope, fresh observations and pending checks. Never paste a token, private account identifier or raw trace.
