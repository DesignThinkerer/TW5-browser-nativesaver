# TW5-browser-nativesaver

A TiddlyWiki plugin that saves a single-file wiki straight to its HTML file on your disk,
using Chrome's File System Access API. It is a fork of
[slaymaker1907/TW5-fsa-saver](https://github.com/slaymaker1907/TW5-fsa-saver), which has
not changed since February 2022 (version 0.7.1).

It works in Chrome and Edge 86+ and in Chrome on Android 132+. Firefox and Safari don't
have the file pickers it needs; there, TiddlyWiki falls back to its other savers.

Project site, with a live demo: https://designthinkerer.github.io/TW5-browser-nativesaver/

# Installing

- Download the plugin from the [project site](https://designthinkerer.github.io/TW5-browser-nativesaver/)
  or from a [GitHub release](https://github.com/DesignThinkerer/TW5-browser-nativesaver/releases),
  and drag the file into your wiki, or
- open the [demo wiki](https://designthinkerer.github.io/TW5-browser-nativesaver/demo.html) and
  drag the plugin from it into your wiki, or
- build the plugin file yourself (see Development).

The plugin keeps the title `$:/plugins/slaymaker1907/browser-nativesaver`, so a new version
replaces the old one and keeps your settings. Save once and reload after installing.

# Using it

- The first save asks you to choose the wiki file. Chrome needs a click for this, so start it
  with the save button. The picker suggests your wiki's file name.
- Settings and status are in Control Panel, Saving, HTML Native File System Saver. The status
  shows which file the wiki is saved to, whether it is remembered, and whether Chrome will ask
  for permission at the next save.
- Leave the consistency check on: it refuses to overwrite the file if it was changed
  elsewhere, for example by the same wiki open in another tab.

## Remembering the file

Over http(s), the chosen file is remembered, so after a reload you are not asked for it
again. Chrome may ask once for permission to edit it; choose "Allow on every visit" if it
offers it.

When the wiki is opened from disk (`file://`), the file is only remembered if you tick
"Remember the wiki file between visits". That is a potential security issue: Chromium
browsers treat every page opened from disk as the same origin, so an untrusted HTML file you
open from disk could then write to your wiki (and, with versioned backups, to every file in
its folder). Merely visiting a website is not enough to exploit this. Serving the wiki folder
from a local web server (for example `python3 -m http.server --bind 127.0.0.1`) avoids it.

## Backups

It is recommended to back up the location where you store your wiki regularly. With "Single
file with versioned backups", you choose a folder instead of a file, and each save also
writes a copy to `{folder}/backups/{wiki file name}/`, named after the date and time of the
save (UTC). The 20 most recent are kept; you can change the number in the settings (0 keeps
all). Only backups named this way are ever deleted.

# Changes

## 0.9.0

- **The file picker suggests your wiki's file name**, in the folder used last time, and asks
  before saving to a file with another name.
- **The first save after opening the wiki is checked too**: a remembered file changed after the
  page was opened is not overwritten. The check compares the file's time and size instead of
  reading the whole wiki on every save.
- **The settings page shows the status**: the file, whether it is remembered, whether Chrome
  will ask for permission, the last save and the last error.
- **Clearer settings**, including what the IndexedDB option exposes and that versioned backups
  give access to the whole folder.
- **The welcome dialog only appears when a click is needed** to start saving.
- **Readme and license tabs** on the plugin page.
- **Versioned backups are named by date and time**, and only the most recent 20 are kept
  (configurable). 0.8.0's hash-named backups are never deleted.
- A remembered file that still has permission is reused without requesting it again, and the
  saver is offered when the browser has the save file picker it uses.
- Tooling: TypeScript 7; `npm run build` writes a standalone plugin file; the bundled copy of
  TiddlyWiki and the tiddlywiki.com build are gone; tests run in real TiddlyWiki and Chrome;
  GitHub Actions run the tests and publish releases.

## 0.8.0

- **"Check consistency?" works.** The checkbox had no effect: the check always ran.
- **The chosen file is remembered over https.** 0.7.1 only remembered it if the `file://`
  IndexedDB box was ticked. On `file://` it is still only remembered if you allow it.
- **Permalinks don't lose the file.** Opening `wiki.html#SomeTiddler` no longer asks for the
  file again.
- **Cancelling the file picker no longer breaks saving.** The next save asks again. 0.7.1
  failed every save (and also downloaded the wiki) until a reload.
- **A failed write no longer blocks later saves**, and the previous version stays on disk.
- **Saves run one after another**, so an autosave during a save no longer shows a false
  "does not match" error.
- **Saving keeps working after the tab sits in the background.** Chrome can revoke access
  then; the saver now asks again on the next save after a click.
- **"Reset file save location" no longer hangs** the next save.
- **Switching to versioned backups without reloading works** (it asks for the folder).
- **Backup names are the full SHA-256** of the content (0.7.1 dropped leading zeros).
- Error messages say what to do, for example that a click is needed.
- Removed dead code: a stale, empty sync adaptor module in the published plugin, an
  `onclick` that `$button` ignores, and picker checks that never trigger.

After upgrading from 0.7.1, the remembered location uses a new key, so the file is asked
for once more.

# Development

Needs Node.js 22 or later. Run `npm install` first.

## Building

Run `npm run build`. It compiles the TypeScript in `src/` and writes the plugin to
`dist/$__plugins_slaymaker1907_browser-nativesaver.json`, which you can drag into a wiki.

## Testing

Run `npm test`. It compiles the TypeScript and runs the `node:test` suites in `test/`:

- `saver.test.mjs` runs the saver against `test/harness.mjs`, a fake browser modelled on the
  File System Access and File System specs: the pickers need a recent click, `getFile()` only
  checks permission while `createWritable()` can ask again, and writes replace the file on
  close.
- `tiddlywiki.test.mjs` builds the plugin file and loads it into TiddlyWiki (the `tiddlywiki`
  npm package): it registers, and its pages render with the status.
- `browser.test.mjs` saves a real single-file wiki in Chrome (`playwright-core`). Chrome's
  picker cannot be automated, so it returns a file from the browser's private storage
  instead. It uses the Chrome at `CHROME_PATH` or a usual install location, and is skipped
  without one.
- `plugin.test.mjs` checks the plugin's tiddlers and `package.json`.
- `docs.test.mjs` checks the project site in `docs/`: the demo wiki and the plugin download
  match the sources, the page's metadata and links are complete, and in Chrome the page loads
  without errors, fits a 320 px screen, and its save example, download and demo link work.

The tests run on GitHub for every push to `main` and every pull request.

## The project site

`docs/` is the project site, served by GitHub Pages (branch `main`, folder `/docs`):
`index.html` is the landing page, `demo.html` a demo wiki with the plugin, and
`browser-nativesaver.json` the plugin file it offers for download.

After changing the plugin, run `npm run update-docs`. It replaces the plugin inside
`docs/demo.html`, leaving the rest of the wiki untouched, and rewrites
`docs/browser-nativesaver.json`. A test fails if either is out of date.

## Releasing

Set the version in `src/plugin.info`, `package.json` and `docs/index.html` (tests check
that they match), run `npm run update-docs`, then push a tag named after the version, for
example `v0.9.0`. The Release workflow runs the tests and publishes a GitHub release with the
plugin file attached.
