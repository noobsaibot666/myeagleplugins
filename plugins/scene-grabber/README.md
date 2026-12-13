# Scene Grabber

Grab still frames and short clips from videos selected in Eagle and save them straight back into Eagle, without stopping playback.

## Use

1. Select one or more videos in Eagle (other items are skipped), then open **Scene Grabber**. Selecting different videos and returning to the window reloads them; **⟳** reloads by hand.
2. Play or scrub to a moment, then:
   - **Grab Frame** (`F`) saves the frame on screen at full resolution.
   - **Grab Clip** (`C`) saves a clip that starts at the playhead. Pick **2s / 4s / 6s** (`1` `2` `3`) or type a custom length. The orange band on the play bar shows what will be captured.
   - **Preview speed 1× / 1.5× / 3×** changes only how fast the player plays. Grabs are always saved at normal speed: a 6 s clip is 6 s long whatever speed you watched it at.
   - The speaker button (`M`) mutes playback. It doesn't affect saved clips (see *Include audio* in Settings).
3. Grabs run in the background: keep playing and keep grabbing. The **Jobs** panel shows progress. Failures stay on screen with **Retry** and **Details**.

| Key | Action |
|---|---|
| Space | Play / pause |
| J / K / L | Play backward / stop / play forward. Press J or L again to go faster (1×, 1.5×, 2×, 3×, 4×, 8×) |
| K + J / L | Hold K and tap J or L to step one frame |
| F / C | Grab frame / clip |
| M | Mute / unmute playback |
| 1 / 2 / 3 | Clip length 2 / 4 / 6 s |
| ← / → | Step one frame |
| Shift + ← / → | Jump 1 s |
| ↑ / ↓ | Previous / next video |

## Naming

Default: `{video}_{tc}_{type}`, for example `Interstellar_00-01-23-12_frame.png` and `Interstellar_00-01-23-12_clip-4s.mp4`. The timecode (`HH-MM-SS-FF`) is zero-padded, so sorting by name in Eagle shows grabs in timeline order. Other tokens: `{n}` (grab number per video) and `{date}`. Duplicate names get `_2`, `_3`. Each item's annotation records the source video, timecode and source item id.

## Settings

- **Save to:** the source video's folder (default), the folder selected in Eagle, or a chosen folder, optionally inside a `<Video> – Scenes` subfolder.
- **Frames:** PNG or JPG.
- **Clips:** *Accurate* (H.264 MP4, starts on the exact frame, hardware-encoded on macOS) or *Fast* (stream copy, instant, may start on the nearest earlier keyframe; sped-up clips are always re-encoded). Audio on/off.
- **Tags**, **parallel jobs** (1–4), and **ffmpeg/ffprobe paths**.

## How it works

The player is only used to choose the moment. Every grab runs ffmpeg on the **original file** (`-ss` before `-i`, frame-accurate), so output quality never depends on the preview. Formats Chromium can't play (ProRes, DNxHD, MXF…) get a low-res H.264 preview copy built in the background and cached in the system temp folder. Grabs still read the original file.

## Requirements

`ffmpeg` and `ffprobe` (`brew install ffmpeg` on macOS). They are found through your login shell, `/opt/homebrew/bin` or `/usr/local/bin`, or you can set the paths in Settings.

## Verification

From the repository root:

```bash
npm --prefix plugins/scene-grabber test     # includes an integration test with real ffmpeg (skipped if missing)
npx eslint plugins/scene-grabber
npx tsc --noEmit -p plugins/scene-grabber
python3 scripts/package-scene-grabber.py
```
