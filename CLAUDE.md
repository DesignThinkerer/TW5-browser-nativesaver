# TW5-browser-nativesaver

A TiddlyWiki plugin, "Native Saver" (`$:/plugins/slaymaker1907/browser-nativesaver`), that
saves a single-file wiki to its HTML file with Chrome's File System Access API. Fork of
slaymaker1907/TW5-fsa-saver. It needs TiddlyWiki 5.2.2 or later. Two ways of opening a wiki
matter: from disk (`file://`), which the maintainer uses, and over http(s), as the demo. A page
that is not http(s) counts as opened from disk, e.g. a file opened on Android (`content://`).

The repository also holds its optional companion, `$:/plugins/theophile.dev/nativesaver-files`
("Native Saver Companion"): with the File Uploads plugin (`$:/plugins/commons/file-uploads`, by
Saq Imtiaz, from his plugin library at https://saqimtiaz.github.io/SQPL/), it moves images out
of the wiki into a folder beside it.

A third plugin, `$:/plugins/theophile.dev/nativesaver-tiddlers` ("Native Saver Tiddlers"),
experimental, saves each tiddler to a file of its own beside the wiki (issue #286). The three
plugins have one version and are released together.

## Layout

- `src/*.ts`: the plugin's JavaScript, one TiddlyWiki module per file. `saver.ts` is the saver
  (what TiddlyWiki calls, the buttons, the save itself); it imports the others, which ship as
  libraries. Each file's header says what it holds:
  - `config.ts`: settings, the debug log, what TiddlyWiki asks of a saver. `status.ts`: the
    status tiddler.
  - `page.ts`: what the page's address tells. `server.ts`: whether the page's web server takes
    PUT, and whether it serves the wiki file, and so its folder, each asked once; and whether
    an answer of it says that a file was written or deleted. `errors.ts`:
    `SaveError`, messages.
  - `files.ts`: reading, writing and permission through handles. `storage.ts`: the files
    beside the wiki by path (`WikiStorage`), through the folder's handle or by HTTP, for the
    backups and other plugins. `listing.ts`: the list of a folder by HTTP, as the loader gives
    it, else with PROPFIND, as a WebDAV server gives it.
  - `put.ts`: saving by PUT where the server takes it (`ServerWiki`): the check by ETag and
    revision mark, the save, the server's refusals.
  - `backup-copy.ts`: a second saver module, for a backup opened in a tab over http(s). It
    takes the saves there, so that TiddlyWiki's own saver for http(s) does not save the copy
    over the backup; the save button downloads the copy.
  - `remembered.ts`: the handle kept in IndexedDB. `location.ts`: pickers, `SaveLocation`.
  - `tabs.ts`: keeps the open tabs of one wiki in sync over http(s) (BroadcastChannel).
    `peer-save.ts`: the messages, and what a tab makes of another tab's save: whether it went to
    its own file, whether it was made with its own password (`FilePassword`), and whether it has
    the drafts and settings the tab changed (`OwnUnsent`). Also what a tab had taken from the
    others when this one began to follow it (`PeerAcks`), the revision each own save goes over
    (`OwnSaves`), and the file's tiddlers after another tab's save (`LastEdits`).
  - `conflict.ts`: the check before a save and the write after it, under the lock shared by
    the tabs, the revision mark, and the same check when the tab comes back into view
    (`onPageShown`).
  - `merge.ts`: for a conflict, what each side changed: the file's tiddlers, as TiddlyWiki
    reads them, and the page's as it last had the file's version (`Baseline`, taken on opening
    and at each save, through the save template's filter). The file is read once for a
    conflict, and again at a save the user starts; this page's side follows its edits.
    "Combine and save" (`combine`) reads it again and takes its changes into the page, when no
    tiddler changed on both sides, and no code or settings of the saver in the file.
  - `replace.ts`: the version that "Replace" keeps first, as a backup or a download, and whether the
    file still is that one.
  - `backups.ts`: backup names, pruning, the list in the settings. `compressed.ts`: with
    "Compress backups" (`compress-backups?`), a backup as a page that holds the wiki compressed
    (`CompressionStream`, gzip in base64) and writes it in place of itself as it opens
    (`DecompressionStream`, `document.write`). `markedAsBackup` puts a mark in each backup, and in
    the version "Replace" keeps, for the tiddler files plugin: see `restored.ts` there. It also
    makes its revision another one, "<revision> backup": put back while a tab is open on that
    very save, the backup is then a change made elsewhere.
  - `accessible-dialog.ts`: opens the dialog; keyboard and screen reader support for it.
    `install.ts`: "Install app", where the browser has `navigator.install()` and the page a
    manifest link, as the loader gives each wiki.
  - `folder.ts`: `wikiFolder()` and `wikiStorage()`, the wiki's folder and the files beside it
    for other plugins. Their conditions and their names are a promise to them: see "For other
    plugins" in `README.md`. So is the title of `ui-folder.tid`, which they transclude to let
    the user choose the folder.
- `src/*.tid`, `src/plugin.info`: the settings, status, dialog, readme and styles.
  `ui-state.tid` derives the variables every template reads (`state`, `file`, `folder`...) and
  defines the `action` macro, once: it shows the view named by `nativeSaverView`. The settings
  page, the dialog (its title, footer and body) and `ui/folder` go through it. `ui-conflict.tid`
  is the conflict text of the status and the dialog.
  `save-style` is `single-file`, `single-file-folder` or `single-file-version-backup` (the
  folder with backups). `ui-save-to.tid` is the choice of the file or the folder, and of
  backups, in the settings and the dialog.
  `settings-data.tid` ships every setting, with the value the settings page shows by default
  (a test): `setting()` reads one that a wiki's own settings tiddler leaves out from it.
- `companion/`: the companion plugin, compiled by its own `tsconfig.json` into
  `build/companion/`. `uploader.ts` is the `uploader` module File Uploads calls: it writes a
  tiddler's file into `files` beside the wiki, through the storage `wikiStorage()` gives (the
  folder's handle, or PUT on the server that saves the wiki: it does not know which).
  `startup.ts` sends File Uploads its tiddlers (`tm-upload-tiddlers`) when that storage can be
  written, and tells the settings whether it can. It also tells the user, once in a wiki with a
  password, that these files are not encrypted (`told-not-encrypted`, never deleted: with two open
  tabs, one that has no password yet would undo it in the other). `files.ts` lists the files no
  tiddler points to, and puts the files back into their tiddlers once the user confirms, for the settings'
  buttons (`nsf-list-unused`, `nsf-ask-put-back`, `nsf-put-back`, `nsf-try-again`, heard by
  `startup.ts`, which
  forgets what they found when the wiki file or the files' folder changes). Neither deletes a
  file. `config-uploader.tid` and
  `config-uploads-enabled.tid` are File Uploads' two settings as shadows: `nativesaver` as its
  uploader, its automatic uploads off. They win because File Uploads has `plugin-priority` 0
  and the companion none: a plugin with a priority gets its shadows first. The settings
  transclude the saver's `ui/folder`.
  `library.tid` is the tiddler `SQPL`, with the title, caption and address that Saq Imtiaz's
  site gives it: it adds his plugin library to "Get more plugins", once in a wiki that already
  has that tiddler. Its `plugin.info` has no version: the build takes the saver's. Its
  `parent-plugin` is File Uploads, as for File Uploads' own uploaders: "Get more plugins"
  lists it under File Uploads and installs File Uploads with it, from the same library.
- `tiddler-files/`: the tiddler files plugin, compiled by its own `tsconfig.json` into
  `build/tiddler-files/`. Content tiddlers go to `tiddlers/` and drafts to `drafts/` beside the
  wiki, through `wikiStorage()`; code and the plugins' settings stay in the wiki file, which is
  then a snapshot, saved by the saver (`saveSnapshot`, `markSnapshotDirty` in `src/folder.ts`).
  - `format.ts`: the groups of tiddlers, `.tid` files for text of any type and `.json` files
    for what a `.tid` cannot hold or TiddlyWiki keeps as base64, e.g. an image
    (`tiddlerExtension`), filenames by the rules of TiddlyWiki on Node.js, the manifest, and
    `refuseNodeFolder`: the plugin stops (`NodeFolderError`, the state `node`) where `tiddlers`
    has what only TiddlyWiki on Node.js reads, i.e. a `.meta` file, a subfolder or
    `tiddlywiki.files`. `store.ts`: what is known of each file, and the syncer's side.
    `conflicts.ts`: conflict copies, alerts, the revision a draft was opened from, the saver's
    settings, and the whole-wiki saves while the adaptor is inactive.
  - `peers.ts`: over http(s), what the tabs of one wiki tell each other of the files they wrote
    or deleted (BroadcastChannel). A tab takes another's revision only when its page has had
    that version, which tab sync gives it (`delivered`, called by the adaptor). Otherwise it
    keeps its own, and its next write finds the file changed.
  - `adaptor.ts`: the sync adaptor. TiddlyWiki picks it as the wiki opens, when the setting is
    selected, Native Saver is there, and no other sync adaptor has the wiki. It tells the saver's tab sync what the files had before
    a tab opened (`writtenBefore`): that tab has read the files, and is not sent those.
    `save.ts`: writing and deleting one tiddler's file.
  - `manifest-macro.ts`, `manifest.tid`: the manifest in `<head>` at each save (each file's
    title, size, time and hash, `files` when the page writes them, and `snapshot` when they and the
    wiki file agree), and
    the opening script. `open.ts`, `open-hook.ts`: that script, which reads the changed files
    before TiddlyWiki starts. It is written into the page by `toString()`: no import, no
    `require`, no `for await`. `open.ts` also gives the version a draft was opened from.
  - `reconcile.ts`: the check as the folder is reached, between the manifest, the wiki file's
    tiddlers, the page and the files. `adopt.ts`: the first time, without a manifest, or with
    one whose files are not in the folder: every tiddler is written, and other tiddler files
    are loaded once the user says so (`nst-load-files`, `nst-keep-wiki`, heard by the adaptor;
    the tiddler `load-files` and an alert ask). Each of the three listings of `tiddlers` at
    opening goes through `refuseNodeFolder`: the first time, with a manifest, and in the
    opening script, which has its own copy of the test. The adaptor then forgets the manifest:
    the wiki is one file, as one that never had tiddler files.
  - `restored.ts`: a backup put back in place of the wiki file (`BACKUP_MARK`, which the saver puts
    in each backup, and `manifest-macro.ts` keeps until the user has chosen). The opening script
    then does nothing, and the page asks, as `adopt.ts` does: the files go back to the backup's
    tiddlers, with what they had in one file in `backups/`, or the wiki takes them in. A backup
    runs the plugin it holds: one made before 0.55 does not ask. The page is an unanswered backup
    while its `<head>` has both the mark and a manifest (`backupMark` in `open.ts`): its saves
    keep the mark and that manifest, not the store's, which has the files' state, also with the
    setting cleared. It is not in sync with other tabs while the state is `wait` or `ask`, i.e.
    where it will ask or asks (`isUnansweredBackup` in the saver's `backups.ts`). `planLoad` says
    what is newer in the files, and so whether there is a question. `loadNewer` keeps the page's
    edits in `backups/`, then changes the page at once: what can fail comes before, or leaves a
    page as any other.
  - `switch.ts`: the setting (`$:/config/nativesaver-tiddlers/enabled`, shipped as `no`: the
    user selects it), the state tiddler the settings read, and "Save to" set to the folder the
    first time. A wiki with a manifest in its page and no setting of its own, as 0.49 left it,
    counts as selected, and the adaptor writes its setting (`keepSelected`).
    `hasOtherSyncAdaptor` says whether the wiki syncs with a server: the plugin then does
    nothing, and the state is `server`. Cleared,
    the wiki is one file again: the manifest stays, without `snapshot` and without the opening
    script, and the page checks the wiki against the files when the setting is selected again.
  - `password.ts`: a startup module. As the wiki gets a password, it tells the user, once
    (`told-not-encrypted`, as the companion's), that the files written before are not encrypted.
    Also with the setting cleared, where there is no adaptor.
  - `settings.tid`, `readme.tid`, `plugin.info` (no version: the build takes the saver's).
- `scripts/plugin-files.mjs`: builds the three plugin files, the demo wiki and the site,
  updates `docs/`, makes the release notes. `SAVER`, `FILES` and `TIDDLERS` describe the
  plugins, `SITE` gives the site's address. `scripts/screenshot.mjs` retakes the two
  screenshots in Chrome.
- `test/`: `harness.mjs` is the fake browser behind the saver's tests, and holds their shared
  steps (`savedOnce`, `reopen`, `status`): `saver.test.mjs` (saving, its status and dialog,
  autosaves, the buttons), `location.test.mjs` (choosing and remembering the file or the
  folder), `conflict.test.mjs` (the check before a save, the website's version, two tabs),
  `backups.test.mjs`, `put.test.mjs` (saving by PUT on a server that takes it, as the loader),
  `storage.test.mjs` (the files beside the wiki, through the handle and by HTTP),
  `webdav.test.mjs` (the list of a folder on a WebDAV server, and what needs it, with what four
  servers answered in `test/webdav/`),
  `merge.test.mjs` (what changed, in the oldest supported TiddlyWiki, and through the saver).
  `tiddlywiki.test.mjs`
  loads the plugin into TiddlyWiki, current and oldest supported. `companion.test.mjs` does so
  for the companion (`companion-oldest.test.mjs` runs it on the oldest), with File Uploads, and
  a stand-in for the saver's `folder.js` that gives the saver's own storage over the fake folder
  or the fake server, and calls the uploader as File Uploads does. `plugin.test.mjs`
  checks the tiddlers and modules of the three plugins, `release.test.mjs` the release notes and
  workflow. The `tiddler-files*.test.mjs` run that plugin on both TiddlyWiki versions, with
  TiddlyWiki's own syncer in the fake page of `tiddler-files-rig.mjs`, over a folder handle and
  a PUT server: the formats (`tiddler-files`), the adaptor, with enabling and disabling it
  (`-adaptor`), a wiki opened again, in several windows that are not in sync (`-again`), a backup
  put back in place of the wiki file (`-restored`), the
  opening script and check (`-open`), what the settings are told (`-switch`), two tabs of one
  wiki, in sync and not (`-tabs`), the plugin as built (`-plugin`), and Chrome with a folder handle, with TiddlyWiki on Node.js as the server, and beside the
  tiddlers that server wrote (`-browser`);
  `loader.test.mjs` has it in the loader.
  `browser.test.mjs` (saving), `webdav-browser.test.mjs` (the demo on a small WebDAV server),
  `docs.test.mjs` (the site, served as GitHub Pages serves it, with the loader) and
  `library.test.mjs` (the demo as plugin library) use Chrome.
  `sw.test.mjs` runs functions of the loader's service worker in Node, with fake handles.
  `screenshot.test.mjs` runs `scripts/screenshot.mjs` into a temporary folder.
- `loader/`: the loader of issue #110 (`index.html`, `sw.js`, `404.html`, `icon.svg`): its
  service worker serves wikis from folders, which the plugin saves by PUT (`src/put.ts`). It
  is a file server with rules (README, "The loader"): PUT creates files
  under `files/` and `backups/`, and replaces them under `files/` only; DELETE deletes dated
  backups only; a folder lists itself as JSON. `npm run loader` serves it on localhost with
  `scripts/serve-loader.mjs`, as GitHub Pages does. `test/loader.test.mjs` runs it in Chrome,
  with and without the plugin. A release attaches its files as `loader-X.zip`. The site serves
  it at `loader/` (`buildSite`), with its `404.html` at the site's root, the only one GitHub
  Pages uses.
- `.github/workflows/`: `test.yml` on pushes and pull requests, `pages.yml` deploys the site
  from `main`, `release.yml` publishes a release when a merge brings a new version.
- `docs/`: the GitHub Pages site. `index.html` is the landing page,
  `browser-nativesaver.json` the download, `nativesaver-files.json` the companion's,
  `nativesaver-tiddlers.json` the tiddler files plugin's,
  `settings.webp` and `conflict.webp` the screenshots of the settings and of the conflict dialog.
- `demo/`: the wiki behind `demo.html` on the site, on the oldest supported TiddlyWiki, with
  the three plugins. It also has File Uploads (`demo/tiddlers/file-uploads.json`, 0.1.8,
  unchanged: a test has its hash), set up by the companion's shadows: its uploader selected,
  its automatic uploads disabled. It opens on three notes, found by the tests from
  `$:/DefaultTiddlers`, not by their titles: one shows the saver and its settings, one
  the companion and how to try it (a copy opened from its folder moves files out, the demo on
  the website does not), the last the tiddler files plugin, which is not selected there, and
  how to try it in such a copy.
  It opens without the dialog: `demo/tiddlers/BrowserNativesaverSettingsData.tid` holds only
  the settings the demo changes, and `buildDemo` completes it with the plugin's, since a
  tiddler replaces the plugin's own whole. Every file in `demo/tiddlers` is `.tid` or `.json`:
  any other becomes a tiddler named after its path. The demo is also the plugin library, and
  is not committed: the Pages workflow builds it (`npm run build-site`, into `dist/site`).
  `demo/tiddlers/single-file-library.json` is the maintainer's plugin, version 1.1.5 with two
  changes (`core-version`, and an `assetList` of the three plugins and File Uploads); it
  writes the library's index while the wiki is rendered, and is left out of the file.
  `src/library.tid` gives wikis the library's address: changing it cuts off the wikis that
  have the old one.
- `README.md`: user docs, the Roadmap, development notes. `CHANGELOG.md`: the changes of each
  version, newest first, the source of the release notes. `TESTING.md`: checks to do by hand.

## Commands

- `npm test`: compiles and runs every test.
- `npm run compile`: compiles `src/`, then `companion/`, then `tiddler-files/`.
- One test: `npm run compile`, then
  `node --test --test-name-pattern="..." test/saver.test.mjs`. The tests load `build/`.
- `npm run build`: writes the three plugins to `dist/`.
- `npm run update-docs`: puts the current plugins into `docs/browser-nativesaver.json`,
  `docs/nativesaver-files.json` and `docs/nativesaver-tiddlers.json`. A test fails when one is
  out of date.
- `npm run build-site`: writes the site as it is deployed to `dist/site`.
- `npm run site`: builds the site and serves it on localhost, as GitHub Pages does
  (`scripts/serve-site.mjs`, which `docs.test.mjs` uses too).
- `npm run screenshot`: retakes `docs/settings.webp` and `docs/conflict.webp`, at the size
  `docs/index.html` gives them (a test).

## How to work

- Tests first: write the test that shows the bug or the new behaviour, see it fail for the
  right reason, then implement.
- For a design choice (new behaviour, wording of the interface, dropping support), say what
  you would do and wait for the maintainer's answer before coding.
- One change, one branch from `main`, one pull request. The maintainer merges.
- Review your own diff before pushing, and say what you could not verify.
- Use TiddlyWiki's own code where it exists (`$tw.utils`, messages heard at `$tw.rootWidget`,
  core macros) instead of duplicating it. Check that it exists in the oldest supported version.
- Keep all text short: interface, readme, release notes. The plugin description is one line.
- Write the interface as TiddlyWiki writes its own: short sentences with one idea each, the
  active voice, full words ("cannot", "does not"), "e.g.", "select" for a choice in Chrome,
  "enable" and "disable", "filename", and the names of buttons in double quotes. A note of one
  sentence has no full stop. A button's label is not repeated in the text beside it.
- In wikitext, write `~TiddlyWiki`: without the tilde it is a link where CamelCase words link.
- The plugin description and readme name the Claude model the fork was made with. Change
  that only when the maintainer says so.

## Rules of the saver

- Never replace a file that was changed elsewhere without asking. "Replace" keeps its version
  first, as a backup or a download, and saves over that version only (`replace.ts`), or replaces
  nothing: a file changed again meanwhile is a conflict again. A save that writes a backup first
  looks at the file again after it.
- The saves TiddlyWiki makes after edits never open a picker, a permission prompt or a
  question. They stop, and the dialog shows once for that situation.
- Chrome opens pickers and prompts only within a few seconds of a click, so buttons ask on
  the click, before the wiki is rendered for saving.
- Only this wiki's dated backups are ever deleted.
- In the folder, the wiki file is "Wiki filename", else the name in the page's
  address, else, for a page opened from disk, the file with the page's revision mark
  (`wikiFileNameIn`). The wiki's title only names a file that does not exist yet, and a page
  opened from disk is asked before that file is created.
- The check and the write run in one tab at a time, under a lock shared by the tabs
  (`withSaveLock`). Nothing in there waits for the user.
- On a web server that takes PUT (the loader, TiddlyStow v2, WebDAV), saves go to the page's
  address by PUT, whatever "Save to" says, with the ETag the page knows as If-Match. The page's
  remembered file is neither read nor written there, no picker opens, and there is no lock: the
  server serialises the saves. Backups and the files of other plugins go beside the wiki by
  PUT too, through `WikiStorage`.
- There, a save counts only with 200, 201 or 204, not redirected (`ServerWiki.save`). Where
  that answer has no ETag, a HEAD follows: the save does not count when the file has the ETag
  it had, or none, and not the size of what was sent, e.g. a login page answered. With the ETag it
  had, or with neither ETag nor size, the start of the file is read: it has the mark of the save, or
  the save does not count. A new ETag is a save whatever the size: Tiddlyhost answers a PUT with 204 and no ETag, and HEAD without
  the file's size (read in its source). The body does not tell: Apache's mod_dav answers a
  real save with a page (201). A HEAD that fails leaves the save counted.
- The files beside the wiki (`storage.ts`) count as written or deleted by the same rule
  (`answersDone` in `server.ts`), without the HEAD after.

## Things that bite

- The names people see, "Native Saver", "Native Saver Companion" and "Native Saver Tiddlers"
  (up to 0.39.0 "HTML Native File System Saver" and "Native Saver Files"), are not the plugins'
  titles. The titles never
  change: wikis, their settings, other plugins and the library know the plugins by them.
- `src/*.ts`, `src/*.tid` and `tsconfig.json` have CRLF line endings. Keep them: replace
  exact strings, and never rewrite these files with a tool that turns CRLF into LF. The files
  in `companion/` and `tiddler-files/` have LF.
- Only a `file://` address is a path (`hasFilePath`). A `content://` one gives no folder, and
  sometimes no file name: the texts and the code must do without them.
- `core-version` in `src/plugin.info`, the `tiddlywiki-oldest` dev dependency and the demo's
  TiddlyWiki go together.
- The compile target stays ES2017, so that a wiki with the plugin still loads in older
  browsers.
- `saver.ts`, `folder.ts` and `tabs.ts` are at 599 of their 600 lines, `storage.ts` at 591,
  `conflict.ts` at 590, and in `tiddler-files/`, `store.ts` and `adaptor.ts` at 599:
  a new feature there starts by moving code out.
- The tiddler files plugin is in the demo, and so in "Get more plugins", and does nothing
  until the user selects its setting. That takes a save and a reload after installing it, and
  again after selecting it: TiddlyWiki unpacks a plugin with modules, its settings included,
  only as the wiki opens, and picks the sync adaptor then. TiddlyWiki runs its adaptor and
  its macro as it starts: they must load, and do nothing, in a wiki without Native Saver, or
  with the setting cleared.
- TiddlyWiki uses the first sync adaptor that offers a class, in an order that differs between
  its versions: in a wiki that TiddlyWiki on Node.js serves, 5.4.1 took the tiddler files
  plugin's, and 5.2.2 TiddlyWeb's. So the plugin offers none where another module does.
- The tiddler files plugin is not compatible with TiddlyWiki on Node.js, and the docs say so:
  nothing presents `tiddlers` as a folder for it (a test). Its server saves a tiddler that is
  not wikitext as a file and a `.meta` file, and deletes the plugin's `.json`: a wiki that
  took that in lost the tiddler from its page. Beside such a folder the first time, the plugin
  wrote a second file for each such tiddler. Compatibility with other tools that save each
  tiddler to a file is not planned (issue #320, closed).
- A hash in the manifest is that of the file as it was written. Up to 0.50, text that was not
  wikitext went to a `.json` file, and such a file stays until its tiddler is edited. So the
  wiki file's copy of a tiddler is compared with that hash in the format of its file
  (`serializeTiddler(tiddler, file)`). In the format of today's rule it looks edited, and a
  file changed elsewhere then makes a conflict copy of a tiddler nobody edited.
- Tiddler files need `wikiStorage()`: a server that takes PUT beside the wiki, or the folder's
  handle when the page is in that folder, i.e. opened from disk or served from it. A Chrome
  test over http has to answer HEAD with the size and time of the file in the folder.
- On a WebDAV server the tiddler files plugin keeps no files, and its state is `refused`: it
  asks the saver (`storageOnWebDav` in `folder.ts`), which lists the wiki's folder to know. The
  opening script reads only the loader's list, and nothing was tried there.
- WebDAV servers differ, and the tests' fake one (`world.putServer.webDav`) is Apache's. Apache
  finds no page at the address of a folder it has: a 404 there does not say the folder is
  missing, PROPFIND does. For a file sent into a folder it lacks, nginx answers 500 and rclone
  404, not 409. nginx's `dav-ext` lists no ETag, and WsgiDAV lists it without its quotes.
- TiddlyWiki's own `put` saver saves any http(s) page whose address answers OPTIONS with a
  `dav` header, and a WebDAV server does so at every address, a backup's too: where Native
  Saver steps aside, another module of it must take the saves (`backup-copy.ts`).
- A server that answers a listing with an error does not say whether it lists at all. Only one
  that has listed a folder fails a save by refusing (`listed` in `listing.ts`); any other
  "does not list its files", and no backups are kept for the visit.
- TiddlyWiki keeps `$:/isEncrypted` in step with the password of each tab (`password.js`), and
  drops it from a store it decrypts. It is not content (`NOT_CONTENT` in `merge.ts`): sent to
  another tab or taken from a file, it made a save write an empty store, or an unencrypted one.
- TiddlyWiki does not give a page its password, only `encrypt()` and `decrypt()` with it. So
  a tab tells the others a mark encrypted with its own at each save (`passwordLock`), and a
  tab that cannot read it, while it reads the one before, is told to reload. One that reads
  neither changed its own password: it is not told, and its next save is the change.
- Tab sync sends no draft, and not the saver's settings: a file has them as the tab that
  wrote it does. So each save tells the other tabs a mark of each (`unsentMarks`), and a tab
  that changed one, and has it otherwise than the file, counts a change (`markSaverDirty`),
  also when TiddlyWiki counted none. A draft that is gone counts for nothing. Not with tiddler
  files: a draft has its own file there.
- Apache's ETag is weak for a second after a write, or as long as the file is dated ahead of its
  clock, and `If-Match` then fails (412). So a 412 is a conflict only when the file's ETag is another
  one; else the save goes without `If-Match`. nginx ignores `If-Match` for a PUT: the check just
  before is all there is.
- Chrome cannot read what `getFile()` gave once the file has changed (`NotReadableError`): what is
  needed of a version later, e.g. its mark, is read at once. The fake does the same.
- `docs/index.html` is at its limit of words (a test): a new line there replaces another.
- The demo is rendered with `--rendertiddler`: single-file-library does not hook `--render`.
  Two builds of it differ, because the revision mark has the time.
- The site is deployed by the Pages workflow; in the repository's settings, Pages has
  "GitHub Actions" as its source.
- The loader on the site changes for everyone at each merge to `main`, not at a release: a
  broken `sw.js` reaches every user's wikis at once.
- The shipped JavaScript has no comments. `scripts/plugin-files.mjs` puts the header of the
  source on top of the compiled code.
- A new `src/*.ts` file needs that header, with `module-type: library`, and is imported as
  `"./name"`. Each one adds about 1 kB to the plugin; no file is over 600 lines (a test).
- File Uploads is in the demo, which also offers it as the plugin library: without it there,
  the companion, its sub-plugin, would not be listed. Its repository,
  github.com/saqimtiaz/tw5-file-uploads, states BSD-3-Clause in `package.json` and has no
  licence file. Keep the copy at its latest version: "Get more plugins" lists as an update
  any version that differs from the installed one. `companion.test.mjs` stands in for it;
  `browser.test.mjs` runs the three plugins together in the demo. Its alerts do not show an
  uploader's error: the companion logs the reason to the console.
- File Uploads stops its task at the first error an uploader gives for a file, and leaves the
  files after it in the wiki. So the companion's uploader gives none: without an address the
  tiddler keeps its content, the reason goes to the tiddler the settings list (`not-moved`),
  and one alert of the companion's own shows as the task ends. `startup.ts` sends such a
  tiddler again only when it changes, when the wiki file or the files' folder does, when
  files can be moved again, or on "Try again": not at each save. Where the user enabled File
  Uploads' own uploads, a task that ends well starts again at once: there the uploader gives
  the error as the task ends (`deinitialize`).
- The settings of File Uploads are compared as they are: a `.tid` file for one must not end
  with a line break ("no", not "no" and a new line).
- File Uploads sends files at every change of the wiki, and an uploader that cannot write
  gets an alert each time, or a loop if it skips quietly. So the companion ships
  `$:/config/fileUploads/uploadsEnabled` as `no`, and `startup.ts` sends the tiddlers itself.
- Chrome offers "Allow on every visit" to a page opened from disk, but does not keep it: access
  ends with the last tab of `file:///`. Over http(s) it keeps it. See "What Chrome keeps" in
  `README.md`.
- Tab sync: a save names the last edit its tab had taken from each tab (`ack`), the gone ones
  too, since a tab that is killed says nothing. A tab that never followed one of them, e.g.
  one reloaded since, takes the save only where the saving tab had those edits already when
  this tab began to follow it: the `ack` of its "sync" says so (`PeerAcks`). Every tab hears every
  "sync", not only the tab that said hello, and takes none that would replace an edit that
  the sender does not have (`wouldLose`). A save's `fromRevision` is the
  revision it went over, not the one at the time it was prepared: two saves can overlap.
- Two tabs follow each other, or neither does. Where only one of them takes the "sync" of the
  other, its next edit of a tiddler replaces the other's, which is then nowhere. So a condition
  on taking a "sync" has to give the same answer in both tabs, whichever message comes first. Two
  tabs with no version of the file in common (`sharesVersion`) drop each other, and a tab that drops
  another one greets the tabs again: that tab may just have been taking its save.
- With tiddler files, a page can go on from a version of the wiki file whose changes are in the
  files, but not in the page. It tells the other tabs the version before (`inPage` in
  `conflict.ts`): with the file's, they took its older text as an edit made over it.
- Chrome drops the access to a folder once no page or worker has a handle of it, and on
  Android a handle read from IndexedDB does not get it back without a click (Chromium's
  source, not tried). So `sw.js` keeps the folder last read for each wiki (`folders`), and its
  403 sends the user to the loader page, never to a reload, which loses the changes not saved.
  The loader adds no script to a wiki's page to keep the handle there: the maintainer's
  decision (issue #341).
- Chrome answers `abort()` on a writable before it releases the file's lock: a `removeEntry()`
  right after can be refused with `NoModificationAllowedError` (about 1 in 200 locally). A file
  whose writable was aborted is removed with `removeFile` (`files.ts`) or `removeFromFolder`
  (the loader's page and worker), which try again. The fakes refuse the first such removal.
- Firefox's handles, of the browser's private storage, have no `queryPermission()` or
  `requestPermission()`: a wiki kept in the browser is never asked, on the loader page or in
  `sw.js`. Everything else the loader calls on a handle must exist in Firefox too. It also
  puts `navigator.storage.persist()` to the user as a prompt: the loader asks on "Add", and at
  each visit only where it has folders, i.e. where the browser decides on its own.
- Chrome fetches a manifest given to `navigator.install()` from the network, past the service
  worker, and refuses blob: and data: ones: the loader page cannot install a wiki, whose
  manifest only the service worker serves. From the wiki's own page, `navigator.install()`
  with no argument ("Install app" in the settings, `install.ts`) and Chrome's menu work,
  through the service worker.
- Chrome asks for parts of a video or an audio file, with a Range header, to seek in it. Served
  whole in answer, the file cannot be seeked at all: `seekable` is empty and a seek goes to 0,
  even for a 4 kB file. `sw.js` answers 206 with the part. The wiki's own page is served whole:
  with the manifest link, it is longer than its file.
- After "Combine and save", a tab's save goes over a revision the other tabs never had. So it also
  names the one the tab had before (`combinedFrom`), by which they take it. A tab that opened with
  the version it took in is sent its edits only once it saved (`sync` in `prepareSave`), and follows
  it from then on: a tab that follows another one without being followed loses edits.
- A tab in a conflict still takes the other tabs' edits: a gap in them would make it refuse every
  later save.
- The file has a tab's save before that tab tells the others. So a tab that finds the file
  changed, with others open, looks again a second later (`changedElsewhere`).
- Chrome sends `beforeunload` also when the user then keeps the tab: tab sync ends at `pagehide`.
- `getTiddler()` gives shadow tiddlers too, and TiddlyWiki queues a change for each one of a
  plugin it registers again, e.g. at each resize since 5.4. They are not edits
  (`isShadowChange` in `merge.ts`).
- TiddlyWiki counts no change once a saver calls back, also for the edits made since it rendered
  the save. So the saver compares them with what it wrote (`recount()` in `merge.ts`).
- Apache (mod_deflate) and Caddy add to the ETag of a compressed answer, and Apache refuses that
  one in `If-Match`. Read every ETag with `etagOf`.
- A browser that cannot reach the folder, e.g. Firefox, saves its edits in the wiki file only, with
  the manifest but without `snapshot`. A page with tiddler files then looks for each in the files
  before it saves over that wiki file (`hasContentOfItsOwn` in `tiddler-files/save.ts`). With
  `files`, the page that saved it writes them too, some seconds later: the check runs again then,
  outside the lock, which that page needs to write them (`onceFilesWritten` in `conflict.ts`).
- After a failed save, only the saver's own timer and the hidden tab save in the background again.
  `saveSnapshot()` refuses: the tiddler files plugin calls it at each change of the status, and
  each failure changes the status.
- A save right after an edit writes the wiki file before the tiddler's file: a newer tiddler file does
  not say that the wiki file lacks the change. The loader compares the two (`changedSince`).
- Tiddler files that cannot be read count as unchanged, and the console names them: a file emptied
  by a sync tool must not delete its tiddler.
- Of two tiddler files whose names differ by case only, a folder on Windows or macOS has one. The
  other is not deleted: its tiddler gets a new file (`manifestTitles`, and `open-hook.ts`).
- In a test, compare a whole wiki file with `assert.ok(a === b)`: the difference of two pages with
  TiddlyWiki's core in them is 30 MB of output.
- Do not add `--test-force-exit` to the test command: Node then drops results.
- `--test-timeout` applies to each test file as a whole, not only to each test. The Chrome
  tests take 45 to 60 s on GitHub, so files have 180 s. Playwright's own waits (30 s) still
  stop a test that hangs.
- The test files run side by side and load `build/`, which `npm test` compiles once. A test
  never runs `tsc` or `npm run build`: that rewrites the files another test is reading.
- Three Chrome tests that reload the page are skipped where headless Chrome cannot read a
  stored file handle. They run on GitHub: the pull request's run must show 0 skipped. Each
  continues on the page of the test before it: a new test does not go between them.

## Releasing

Fixes and refactors bump the patch number; changes in behaviour bump the minor one.

1. Set the version in `src/plugin.info`, `package.json` (`npm version X --no-git-tag-version`)
   and `docs/index.html` (the download's file name and two "Version X").
2. Describe the changes under `## X` at the top of `CHANGELOG.md`.
3. If the settings or the conflict dialog changed their look or their words, run
   `npm run screenshot`, look at `docs/settings.webp` and `docs/conflict.webp`, and check their
   alt text in `docs/index.html`.
4. Run `npm run update-docs`, then `npm test`.
5. Open the pull request and wait for its Tests run.
6. The merge publishes the release: when the version on `main` has no release yet, the
   Release workflow tags it `vX` and attaches the three plugin files and the loader's zip.
   Pushing the tag by hand still works; Claude sessions cannot push tags. The merge also
   deploys the site, so wikis are offered the new version from then on.

## Commits and pull requests

- Subject in the imperative, under about 70 characters, with the version in parentheses for
  a release. The body says why.
- Pull request description: Summary, Changes, Tests, in short bullets. Plain and professional.
