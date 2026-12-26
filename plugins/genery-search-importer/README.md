# Genery Search Importer

Browse and search [Genery](https://genery.io) inside Eagle, and save stills, clips and GIFs to the selected Eagle folder.

## Features

- **Visual Techniques Library** sidebar: all 91 techniques in Genery's own groups (Camera, Angles, Frame, Staging, Time, Transitions, Effects, Popular), with a filter.
- **Search** through Genery's own search box.
- **One-click save**: hover a shot and press ↓.
- **Select several** shots and save them together. Shots that fail stay selected for another try.
- Genery's own right-click menu (**Download as**) also saves to Eagle.
- Items get the title, a link to the shot on Genery, its description and technique tags.
- Files go to the Eagle folder that was selected when the save started.

## Genery account

Saving needs a Genery account. Sign in with the **Log In** button in the Genery page; Eagle remembers the session.

| Format | Genery plan |
| --- | --- |
| Image (preview size) | Free |
| Image HD, Video clip, GIF | Pro |

The plugin only uses Genery's own download menu, so your plan decides what can be saved. It does not work around plan, search or sign-in limits. Google may refuse to sign in inside an embedded window; use email and password instead.

## How it works

Genery runs in a sandboxed `<webview>`. `js/guest-script.js` is injected into the page. It drives the site's download menu and catches the finished file (`<a download href="blob:…">`), which `js/webview-preload.js` passes to the plugin in chunks. The plugin writes a temporary file, imports it with `eagle.item.addFromPath`, then deletes it.

Eagle's Chromium does not support `oklch()` or `color-mix()`, so the script also converts Genery's theme colours.

If saving stops working after a Genery redesign, check the selectors and menu labels at the top of `js/guest-script.js`. The technique list is stored in `js/techniques.js`.

## Verification

From the repository root:

```bash
npm --prefix plugins/genery-search-importer test
npx eslint plugins/genery-search-importer
npx tsc --noEmit -p plugins/genery-search-importer
python3 scripts/package-genery-search-importer.py
```
