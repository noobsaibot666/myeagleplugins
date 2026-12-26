# Genery Search Importer

Browse and search [Genery](https://genery.io) inside Eagle, and save stills, clips and GIFs to the selected Eagle folder.

## Using it

The window shows only the shots. Genery's header, footer, headings and promotions are hidden.

- **Hover** a shot to play its clip.
- **Click** a shot to select it, click again to deselect. **Esc** clears the selection.
- **Save** in the bar at the bottom saves the selection. Shots that fail stay selected for another try.
- **↓** on a shot saves just that one.
- **Progress** shows in the top bar. You can keep browsing the page while it saves.
- **Search** goes through Genery's own search box.
- **Techniques** opens the Visual Techniques Library: 91 techniques in Genery's own groups, with a filter.
- At the end of a list the page says so. If Genery did not send the next shots, scroll down again to retry.
- The top bar shows the target Eagle folder and the format to save.
- **⋯** holds the tag options, Reload and Log out.
- Genery's right-click menu (**Download as**) also saves to Eagle.

Items get the title, a link to the shot on Genery, its description and tags. Files go to the Eagle folder that was selected when the save started.

## Genery account

Saving needs a Genery account. Use **Log in** in the top bar. It changes to **Signed in** once Genery confirms the account; Eagle remembers the session.

| Format | Genery plan |
| --- | --- |
| Image (preview size) | Free |
| Image HD, Video clip, GIF | Pro |

The plugin only uses Genery's own download menu, so your plan decides what can be saved. It does not work around plan, search or sign-in limits. **Continue With Google** opens Google's sign-in page in the same window. If Google refuses it, log in with email; **Forgot password?** sends a link to set a password.

## How it works

Genery runs in a sandboxed `<webview>`. `js/guest-script.js` is injected into the page. It drives the site's download menu and catches the finished file (`<a download href="blob:…">`), which `js/webview-preload.js` passes to the plugin in chunks. The plugin writes a temporary file, imports it with `eagle.item.addFromPath`, then deletes it.

The same script hides everything except the shots and Genery's own dialogs and sign-up messages.

Genery loads a shot's real download addresses only after its menu opens, so the script waits for that request (`/search/metadata/<id>`) before choosing a format. Every file is checked against its type before import.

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
