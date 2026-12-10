# Scene Grabber Implementation Plan

> **For agentic workers:** Work task by task. Steps use checkbox (`- [x]`) syntax for tracking. Each task ends green (tests, lint, type-check) before the next starts.

**Goal:** An Eagle Window plugin that opens the videos selected in Eagle, plays them in a clean player, and grabs **still frames** and **short clips** (2 / 4 / 6 s or custom, starting at the playhead) into Eagle folders with ordered, consistent names. Grabbing must never interrupt playback: every extraction runs in a background queue with progress bars and clear failure reporting.

**Architecture:** The `<video>` element is used only for preview and choosing the timestamp. Every extraction runs **ffmpeg on the original file**, so frames come out at full resolution with the source's colours, whatever the preview had to do to play it. A click captures `currentTime` right away and adds a job. A small queue (2 jobs at a time) spawns ffmpeg asynchronously, reads its `-progress` output to drive the progress bars, writes to a temp folder, then imports with `eagle.item.addFromPath()`. Pure modules (naming, ffmpeg arguments, timecode, queue) hold no Eagle or DOM code, so `node:test` can test them.

**Tech stack:** Plain HTML/CSS/JS, Eagle Plugin API (Chromium 107 + Node 16, CommonJS), ffmpeg + ffprobe (found the way `vimeo-downloader` finds them), Node's built-in test runner, TypeScript checkJs, Python deterministic packager.

---

## Product behaviour (what the user sees)

### Opening
1. Select one or more items in Eagle, then open **Scene Grabber**.
2. The plugin reads `eagle.item.getSelected()` and keeps **videos only** (`mp4 mov m4v webm mkv avi mts m2ts mxf`). Other items are skipped with a quiet note: "2 non-video items skipped."
3. If nothing usable is selected, an empty state says: "Select videos in Eagle, then click Reload."
4. **Reload selection** button, plus an automatic re-read on `eagle.onPluginShow`, so changing the selection in Eagle doesn't need a restart.

### Layout (clean, dark, Eagle-native)
```
┌───────────┬──────────────────────────────────────────────┐
│ [thumb]   │                                              │
│  clip_01  │                VIDEO PLAYER                  │
│  ●3 ▣1    │                                              │
│ [thumb]   │                                              │
│  clip_02  ├──────────────────────────────────────────────┤
│           │ ▶  00:01:23:12 ━━━━━━━━●▓▓▓▓━━━━━━━  04:10   │  ▓ = clip-length preview from playhead
│           │ [2s][4s][6s][__s]   [◉ Grab Frame F] [▣ Grab Clip C] │
│           ├──────────────────────────────────────────────┤
│ Reload ⟳  │ Jobs ▾  2 running · 5 done · 1 failed        │  collapsible tray
└───────────┴──────────────────────────────────────────────┘
```
- **Left rail:** thumbnails (`item.thumbnailURL`), name, duration, and badges counting frames/clips grabbed this session. Click to switch videos. Jobs that are already running keep going, because each job carries its own source path.
- **Player:** custom scrubber. While a clip duration is selected, a translucent band shows exactly what will be captured from the playhead. The timecode display is `HH:MM:SS:FF`, using the fps read by ffprobe.
- **Actions:** duration chips (2 / 4 / 6 / custom), **Grab Frame**, **Grab Clip**. Both work during playback: the timestamp is taken at the moment of the click and the video keeps playing.
- **Job tray:** one row per job, showing a small thumbnail, name, a progress bar, and its status (`Queued → Extracting 42% → Importing → Saved ✓` / `Failed ✕ Retry · Details`). The tray header gives totals. It starts collapsed and expands automatically when a job fails.
- **Toasts:** short, bottom-right, auto-dismiss: "Clip saved to Scenes / Interstellar". A failure toast stays until dismissed and has **Details** and **Retry** buttons.

### Keyboard (window focused)
| Key | Action |
|---|---|
| Space | Play / pause |
| F | Grab frame |
| C | Grab clip (current duration) |
| 1 / 2 / 3 | Duration 2 s / 4 s / 6 s |
| ← / → | Step one frame (paused) |
| Shift + ← / → | Jump 1 s |
| ↑ / ↓ | Previous / next video in the rail |

### Settings drawer (gear icon, saved in localStorage)
- **Save to:** `Same folder as source video` (default) · `Folder selected in Eagle` · `Choose folder…`
- **Subfolder per video:** off / on (`<Video name> – Scenes`, created once with `eagle.folder.createSubfolder` and reused)
- **Frame format:** PNG (default, lossless) · JPG (quality 95)
- **Clip mode:** `Accurate` (default, re-encoded, starts on the exact frame) · `Fast` (stream copy, instant, but can start a little early on a keyframe)
- **Clip audio:** on (default) / off
- **Naming pattern:** with a live preview (see Naming)
- **Tags added:** default `scene-grab` + `frame` / `clip`
- **Parallel jobs:** 1–4 (default 2)
- **ffmpeg / ffprobe paths:** auto-detected, with manual override and a **Re-detect** button

---

## Key technical decisions

### 1. Preview vs. extraction are separate
Chromium 107 can't play everything editors use (ProRes, some HEVC, MXF, DNxHD). So:
- If `<video>` plays the file natively, use it as is.
- If it fires `error` / `MEDIA_ERR_SRC_NOT_SUPPORTED`, make a **preview proxy** in the background: `ffmpeg -i src -vf scale=-2:540 -c:v libx264 -preset ultrafast -crf 28 -c:a aac -b:a 96k proxy.mp4`, cached in `os.tmpdir()/scene-grabber/proxies/<itemId>-<mtime>.mp4`. A progress bar on the player reads "Preparing preview 37%…". Scrubbing still works on the proxy because its timestamps match the source.
- **Extraction always reads the original file**, so a proxy never affects quality.

### 2. Commands (pure builders in `extract-commands.js`)
- **Frame:** `ffmpeg -hide_banner -y -ss <t> -i <src> -frames:v 1 [-q:v 2 for jpg] -progress pipe:1 -nostats <out>`
  Putting `-ss` before `-i` seeks fast and is still frame-accurate when decoding. Typical time is 0.1–0.5 s for H.264 and about 1 s for 4K long-GOP.
- **Clip, accurate:** `ffmpeg -hide_banner -y -ss <t> -i <src> -t <d> -map 0:v:0 -map 0:a:0? -c:v <enc> -c:a aac -b:a 192k -movflags +faststart -progress pipe:1 -nostats <out>.mp4`
  `<enc>` is `h264_videotoolbox -b:v 20M` on macOS when `ffmpeg -encoders` lists it (fast, hardware). Otherwise `libx264 -preset veryfast -crf 16`. Colour tags are kept (`-color_primaries/-color_trc/-colorspace` copied from the probe).
- **Clip, fast:** same, but `-c copy -avoid_negative_ts make_zero`, keeping the source container's extension.
- **Clamping:** `t` is limited to `[0, duration - 1/fps]`, and `d` to `duration - t`. A clip near the end is shortened, and the file name shows the real length (`clip-2.4s`).
- **Probe:** `ffprobe -v error -print_format json -show_streams -show_format <src>` gives duration, fps (`r_frame_rate`), resolution, codec and colour info. It runs once per video when the video is first selected, and the result is cached.

### 3. Background queue (`job-queue.js`)
- Job states: `queued → running → importing → done | failed | cancelled`.
- Concurrency is configurable. Frame jobs **jump ahead of** clip jobs, because they're quick and should feel instant.
- Progress comes from ffmpeg's `-progress pipe:1` (`out_time_us` ÷ expected duration). Frame jobs show an indeterminate bar.
- All work is `child_process.spawn` (async), so the UI thread never blocks. Each job has a timeout (frame 30 s, clip 10 min) and `cancel()` kills the child process.
- Rapid clicks are fine: each click is its own job. Two grabs at the same frame and type are de-duplicated within 300 ms.
- `beforeunload` warns if jobs are still running when the window is closed.

### 4. Saving to Eagle (`eagle-import.js`)
1. ffmpeg writes to `os.tmpdir()/scene-grabber/out/<jobId>/<final name>`.
2. Check that the output exists and is larger than 0 bytes (ffmpeg sometimes exits 0 with an empty file when the seek lands past the end).
3. `eagle.item.addFromPath(path, { name, folders: [targetFolderId], tags, annotation })`, where annotation = `Source: <video name> · <timecode> · <duration> · Eagle item <id>`.
4. Delete the temp file after a successful import. **If the import fails, keep the file**, mark the job failed, and offer **Retry import** and **Show in Finder**.

### 5. Naming and order (`naming.js`)
Default pattern: `{video}_{tc}_{type}`
- `Interstellar_00-01-23-12_frame.png`
- `Interstellar_00-01-23-12_clip-4s.mp4`

Tokens: `{video}` (source name, cleaned), `{tc}` (`HH-MM-SS-FF`, zero-padded so alphabetical order = timeline order), `{type}` (`frame` / `clip-<d>s`), `{n}` (grab number per video, 3 digits, kept in localStorage per item id), `{date}` (`YYYYMMDD`).
- Characters that aren't allowed in file names (`/ \ : * ? " < > |`) are replaced. Names longer than 120 characters are cut.
- **Collisions:** if the target folder already holds an item with that name (checked with `eagle.item.get({ folders: [id] })`, cached per folder), add `_2`, `_3`, …
- Because the timecode is in the name, sorting by name in Eagle shows grabs in story order.

### 6. Failure reporting
Every failure gets a short message for the user, plus the last 2 KB of stderr behind **Details**:
| Cause | Message |
|---|---|
| ffmpeg/ffprobe not found | Banner: "ffmpeg not found — install it or set the path in Settings." Grab buttons are disabled. |
| Source file missing (moved, cloud placeholder) | "Source file not found on disk." |
| ffmpeg exit ≠ 0 | "Extraction failed (ffmpeg exit 1)." + stderr tail |
| Empty output | "No frame at this position." |
| Timeout | "Extraction timed out." |
| Import rejected | "Saved file but Eagle import failed — Retry import." |
| Target folder deleted | Falls back to the source folder and says so. |

---

## File layout

```
plugins/scene-grabber/
├── manifest.json           # id cool.eagle.local.scene-grabber, 1200×780, resizable, #1c1c1e
├── package.json / jsconfig.json / tsconfig.json
├── plugin.png
├── index.html
├── css/style.css
├── js/
│   ├── plugin.js           # wiring: Eagle lifecycle, DOM, events (thin)
│   ├── binaries.js         # ffmpeg/ffprobe detection (adapted from vimeo-downloader)
│   ├── probe.js            # ffprobe → {duration,fps,width,height,codec,color}
│   ├── timecode.js         # seconds ↔ HH:MM:SS:FF, frame snapping   (pure)
│   ├── naming.js           # pattern → safe unique file name         (pure)
│   ├── extract-commands.js # arg builders for frame/clip/proxy       (pure)
│   ├── ffmpeg-runner.js    # spawn, -progress parse, timeout, cancel
│   ├── job-queue.js        # priority queue, concurrency, events     (pure, runner injected)
│   ├── eagle-import.js     # temp → addFromPath, folder resolution, collisions
│   ├── player.js           # <video>, scrubber, clip band, proxy fallback, keys
│   └── ui-jobs.js          # tray rows, toasts
└── tests/
    ├── timecode.test.js
    ├── naming.test.js
    ├── extract-commands.test.js
    ├── job-queue.test.js
    ├── ffmpeg-runner.test.js   # progress parsing with fake child
    └── integration.test.js     # real ffmpeg on a lavfi test clip; skipped if ffmpeg absent
```

---

## Tasks

### Task 1: Scaffold
- [x] `node scripts/new-plugin.js scene-grabber "Scene Grabber"`
- [x] Set the manifest window to 1200×780, min 900×600, `devTools: false`, background `#1c1c1e`. Add `tsconfig.json` like the other plugins and a `plugin.png` logo (placeholder from `scripts/gen-placeholder-logo.js` until the real one is ready).
- [x] Check: manifest/package versions match, `npx tsc --noEmit -p plugins/scene-grabber` passes.
- [x] Commit `feat(scene-grabber): scaffold plugin`.

### Task 2: Pure core (test first)
- [x] `timecode.js`: `toTimecode(sec, fps)`, `toFileTc(sec, fps)`, `snapToFrame(sec, fps)`, handling fractional fps (23.976, 29.97).
- [x] `naming.js`: `buildName({pattern, video, sec, fps, type, duration, n, date})`, `sanitize()`, `uniqueName(name, existingSet)`.
- [x] `extract-commands.js`: `frameArgs`, `clipArgs({mode, encoder, audio, color})`, `proxyArgs`, `clamp(t, d, duration, fps)`.
- [x] Tests: timecode rounding at boundaries, 29.97 drift, clamping near the end, collision suffixes, illegal characters, encoder choice, fast vs accurate args.
- [x] Commit `feat(scene-grabber): naming, timecode and ffmpeg arg builders`.

### Task 3: Binaries, probe, runner
- [x] `binaries.js`: move `which` / `verifyBinary` / detection over from `vimeo-downloader` (keep the Windows `where.exe` CRLF fix). Detect `ffmpeg`, then `ffprobe` (try next to ffmpeg first). Check `ffmpeg -encoders` once for `h264_videotoolbox`.
- [x] `probe.js`: run ffprobe and parse the JSON. Fall back to `<video>.duration` when ffprobe fails.
- [x] `ffmpeg-runner.js`: `run(args, {expectedDuration, timeout, onProgress}) → {promise, cancel}`. Parse `out_time_us` / `progress=end`, keep a ring buffer of stderr.
- [x] Tests: progress parsing with a fake stream, timeout kill, cancel.
- [x] Commit.

### Task 4: Job queue + Eagle import
- [x] `job-queue.js`: add / cancel / retry, frame jobs prioritised, configurable concurrency, events (`update`, `done`, `failed`). The runner and importer are injected.
- [x] `eagle-import.js`: resolve the target folder from the setting (source item's `folders[0]` / `eagle.folder.getSelected()` / chosen id), create the per-video subfolder once, look up existing names for collisions, `addFromPath`, clean up temp files, keep the file on failure.
- [x] Tests: concurrency cap, priority, retry after failure, import failure keeps the temp file (with a fake importer).
- [x] Commit.

### Task 5: Player + selection rail
- [x] Read the selection with video filtering, the rail with thumbnails, Reload, and `onPluginShow` refresh.
- [x] Player: native playback with automatic proxy fallback (progress bar on the player), custom scrubber, the clip band, timecode display, frame stepping, keyboard map.
- [x] Commit.

### Task 6: Grab actions + job tray + toasts
- [x] Grab Frame / Grab Clip capture `currentTime` on click and add jobs. Playback is never paused.
- [x] The tray shows progress per job. Header totals. Retry / Details / Show in Finder. Failure toasts stay. The tray expands when a job fails.
- [x] Session badges on the rail. `beforeunload` guard.
- [x] Commit.

### Task 7: Settings drawer
- [x] All settings from "Settings drawer" above, saved in localStorage, live name preview, Re-detect binaries.
- [x] Commit.

### Task 8: Integration test, docs, packaging
- [x] `integration.test.js`: build a 10 s test clip `ffmpeg -f lavfi -i testsrc2=size=640x360:rate=25 -f lavfi -i sine -t 10`. Grab a frame at 3.2 s (check the PNG exists and is 640×360) and an accurate 4 s clip (check ffprobe duration ≈ 4.0 ± 0.05), plus a clip at 8 s clamped to 2 s. Skipped when ffmpeg is missing.
- [x] `README.md` for the plugin plus a line in the root README. `scripts/package-scene-grabber.py` modelled on the Frame Set packager (`dist/scene-grabber-<version>.eagleplugin`).
- [x] Gate: `npm --prefix plugins/scene-grabber test`, `npx eslint plugins/scene-grabber`, `npx tsc --noEmit -p plugins/scene-grabber`, `git diff --check`.
- [x] Commit.

### Task 9: Live check in Eagle (manual)
- [ ] Import the plugin in Eagle Developer Options. Select 3 videos: H.264 MP4, ProRes MOV, HEVC.
- [ ] Play, and grab 5 frames + 3 clips **while it's playing**. Playback must not stutter, and all items must land in the right folder with ordered names.
- [ ] Rename ffmpeg temporarily: the banner shows and the buttons are disabled. Move a source file: you get a clear failure, and Retry works after restoring it.
- [ ] Grab a 6 s clip 2 s before the end: it's saved as `clip-2s`.

---

## Defaults chosen (change any before building)
1. **Name:** "Scene Grabber", folder `plugins/scene-grabber`.
2. **Destination:** the source video's own Eagle folder, no subfolder.
3. **Frame format:** PNG. **Clip mode:** Accurate (H.264 MP4, hardware-encoded on Mac), audio on.
4. **Naming:** `{video}_{tc}_{type}`, so name order matches timeline order.
5. **ffmpeg** must be installed (same as the Vimeo downloader). Bundling a static ffmpeg in the plugin would add about 80 MB per platform, so it stays out of v1.

## Out of v1 (possible later)
- Marking in/out points for clips of any length (v1 uses fixed durations from the playhead).
- Exporting GIF / WebP animations.
- Automatic scene-cut detection (`select='gt(scene,0.4)'`) to suggest frames.
- Batch "a frame every N seconds" contact sheet.
