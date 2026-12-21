# CutProof

**The video exported. Did it keep the highlight?**

A creator marks a reaction at second eight. The requested clip starts at seven, but playback starts at ten. CutProof is a Night Shift project for engineers who maintain clipping software. The product goal is an overnight test and repair workflow that shows exactly what survived a cut.

[Product specification](docs/PROJECT.md) · [Rules and 100-point scorecard](docs/NIGHT_SHIFT.md) · [Teammate instructions](AGENTS.md) · [Build plan](docs/superpowers/plans/2026-12-20-night-shift.md) · [Five spec reviews](docs/REVIEWS.md)

## Try the media probe

Use Node.js 22.18 or later, npm, Git and FFmpeg with libx264 on PATH. No account or video download needed. The test generates tiny local video files and removes its temporary directory.

```sh
git clone https://github.com/Advaita-G/cutproof.git
cd cutproof
npm ci
npm test
```

Check the aligned fast copy, the lost event, extra footage from timestamp reset, the accurate lossless control, invalid ranges and missing encoder handling. The result depends on codec, container and seek settings. See [FFmpeg seeking](https://ffmpeg.org/ffmpeg.html#Main-options). Synthetic frame identity does not measure audience engagement, audio quality or subjective editing.

## Evidence boundary

The current code is a feasibility probe. Tirion wrote the Node manifest, media inspection code and tests through a Claude plan. Codex coordinated research, specification, review and independent checks. Omega is pinned for the next milestone. No autonomous agent run, AI repair, publishing integration, cloud quality gate, qualifying log or submission is claimed. See [build evidence](docs/BUILD.md).

The full design pairs an authorized multi-stream clipping workflow with agents that investigate and repair its exporter. The first implementation target is the engineering workflow. Record the video of Tirion building before work finishes. Do not commit private sessions, credentials, raw footage or unreviewed run logs.

[MIT](LICENSE) · [Night Shift](https://www.wemakedevs.org/hackathons/nightshift)
