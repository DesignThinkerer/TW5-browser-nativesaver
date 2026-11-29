# TW5-fsa-saver

A fork of [slaymaker1907/TW5-fsa-saver](https://github.com/slaymaker1907/TW5-fsa-saver),
which has not changed since February 2022 (version 0.7.1). Version 0.8.0 fixes the bugs
listed below.

If you just want to install the plugin, download [example-wiki.html](./example-wiki.html)
and import into your wiki.

The plugin works in Chrome and Edge 86+ and in Chrome on Android 132+. Firefox and Safari
don't have the file pickers it needs; there, TiddlyWiki falls back to its other savers.

# Changes in 0.8.0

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

On startup, a modal is displayed with file saver settings. Note that it
is recommended to leave the consistency check on. This helps avoid concurrent
writes such as happens when the same wiki is open in separate tabs.

Allowing IndexedDB usage when the wiki is loaded from file:// instead
of a webserver is a potential security issue. Chromium based browsers
consider every page from file:// to be the same origin. This means if you
open an untrusted html file, it could read/write to your wiki file. Note
that this requires you to explicitly download the html page and then
open it from your file system. Merely going to a webpage served via http(s)
is not enough to exploit this vulnerability.

It is recommended to backup the location where you store your wiki regularly.
However, the single file with versioned backup saver style saves each version
of your wiki under /{selected folder}/backups/{wiki filename/{version hash}.html.

# Updating TW5 Version

This project uses git-subtree to sync with TiddlyWiki 5 as described
in https://www.atlassian.com/git/tutorials/git-subtree.

## Adding Remote

Add the TiddlyWiki5 remote via

```
git remote add tw5 git@github.com:Jermolene/TiddlyWiki5.git
```

## Fetch Changes From Remote

```
git fetch tw5 master
git subtree pull --prefix TiddlyWiki5 tw5 master --squash
```

# Building

1. Run `npm install`
2. Run `node ./build.js`
3. Open `./TiddlyWiki5/editions/tw5.com/output/index.html`
4. Click and drag plugin icon to install in another wiki.

# Testing

Run `npm test` (Node.js 22 or later). It compiles the TypeScript and runs the `node:test`
suite in `test/` against the output in `build/`.

`test/harness.mjs` is a fake browser modelled on the File System Access and File System
specs: the pickers need a recent click, `getFile()` only checks permission while
`createWritable()` can ask again, and writes replace the file on close. It runs the plugin
outside Chrome, so it does not replace trying a change in the real browser.

# Updating example-wiki.html

After changing the plugin, run `npm run update-example`. It compiles the TypeScript and
replaces the plugin inside `example-wiki.html`, leaving the rest of the wiki untouched. A
test fails if the example is out of date.
