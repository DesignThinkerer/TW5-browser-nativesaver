# TW5-browser-nativesaver

Native Saver saves a TiddlyWiki straight to its file. TiddlyWiki usually saves by downloading
a new copy. In Chrome and Edge, it can save straight to its file instead, with the File System
Access API. Three parts, each of use on its own:

- **The loader** opens wikis from folders on your computer, each at an address of its own,
  with lasting access and nothing to install: see
  "[Opening wikis in the loader](#opening-wikis-in-the-loader)".
- **The plugin**, Native Saver, saves a wiki opened from disk or from a website to its file,
  asks before replacing a file changed elsewhere, and keeps dated backups: see
  "[The plugin](#the-plugin)".
- **The companion**, Native Saver Companion, moves images out of the wiki into a folder beside
  it, so that the wiki file stays small: see
  "[Moving images out of the wiki](#moving-images-out-of-the-wiki)".

An experimental plugin, Native Saver Tiddlers, also saves each tiddler to a file of its own
beside the wiki, for quick saves, Git and sync tools: see
"[Saving each tiddler to a file](#saving-each-tiddler-to-a-file)".

Project site, with a live demo: https://designthinkerer.github.io/TW5-browser-nativesaver/

The plugins need TiddlyWiki 5.2.2 or later, and are tested in Chrome on a computer (86+). Edge
86+ and Chrome on Android 132+ have the same file access and should work, but are untested.
Other browsers, such as Firefox and Safari, save with the plugins in the loader and on servers
that take `PUT`, and use TiddlyWiki's other savers elsewhere. The loader needs Chrome or Edge
for folders, and keeps the wiki in the browser elsewhere.

The plugin is a fork of
[slaymaker1907/TW5-fsa-saver](https://github.com/slaymaker1907/TW5-fsa-saver) 0.7.1, unchanged
since February 2022. This fork was made with Claude Fable 5.2 & Opus 5.5, guided and tested by
its maintainer. What each version changed is in [CHANGELOG.md](CHANGELOG.md).

# Opening wikis in the loader

The loader opens wikis from folders on your computer, each at an address of its own: bookmark
it, or install it as an app. Chrome keeps the access between visits, which it does not do for a
wiki opened from disk. Chrome may clear a site's data when the disk runs low: the loader asks
to keep its own, which Chrome grants from how the site is used, e.g. bookmarked or installed.
Firefox asks you instead, when a wiki is added: allow it. Folders need Chrome or Edge on a
computer: elsewhere, e.g. in Firefox, the wiki is kept in the browser, from "Keep it in this
browser" or a wiki file dropped onto the page. It is inspired by
[TiddlyStow v2](https://btheado.github.io/tiddlystow/v2), by btheado.

1. Open the loader at https://designthinkerer.github.io/TW5-browser-nativesaver/loader/. Click
   "Select a folder", select the folder of a wiki and allow saving, or drop the folder onto the
   page. The form shows the folder's name, with "Change" to select another. Name the wiki, e.g.
   `notes`, and click "Add". For a new wiki, select "New empty wiki, from tiddlywiki.com" as
   "Wiki file": the loader writes the latest empty TiddlyWiki into the folder, with Native
   Saver unless you untick "With the Native Saver plugin", as a file named after the wiki, e.g.
   `notes.html`. It never replaces a file. "New empty wiki, prerelease from tiddlywiki.com"
   writes the next version, still in testing.
2. Open the wiki at its address, e.g. `…/loader/w/notes/notes.html`. Bookmark it, or install it
   as an app, with "Install app" in the plugin's settings or from Chrome's address bar or menu
   on its page: the app has the wiki's own icon, `$:/favicon.ico`. When Chrome asks for access
   again, select "Allow on every visit". The loader's page also shows "Allow access" beside
   each wiki that needs it: you can allow them all from there. When a wiki's file is renamed or
   gone, its row says so, and offers the folder's other HTML files.
3. When a save is refused because Chrome asks again for access, do not reload the wiki, which
   would lose its changes. Open the loader in another tab, click "Allow access" there, and
   save again. On Android, Chrome may ask after a switch to another app: keeping the loader
   open in another tab should avoid it (not tried on a phone), and a wiki kept in the browser
   needs no access.

The wiki saves to its file, by PUT, as on any web server that takes it. With this plugin, a save
first checks the file, and a conflict shows in the plugin's dialog, with "Reload" and
"Replace"; "Keep backups" writes the backups beside the wiki, by PUT too. No picker opens, and
the settings show the file: it cannot be changed there. Without the plugin, TiddlyWiki's own
saver for http(s) saves it: when the file changed since the page read it, e.g. in another tab,
it shows "File changed on server" and what to do, and that tab cannot save again until you
reload it. The files beside
the wiki open from it too, e.g. images and the companion's `files`, and you can jump ahead in a
video there. Plugins that save files by PUT write them beside the wiki, under `files` and
`backups`: Native Saver Companion moves images out of the wiki there, and so does File Uploads
with the PUT uploader of its plugin library, with no plugin of ours.

"Keep it in this browser" puts the wiki in the browser's own storage instead of a folder, from
a file of your computer or as a new empty wiki. Browsers without folders have only this, and
a new empty wiki has no plugin in them: Native Saver does not save there. The wiki then lives
inside the browser: clearing the site's data deletes it, and "Download" is the way to take it
out, as its file. When it has files beside it in `files`, "Download with files (ZIP)" gives a
ZIP of both: unzip it, and keep `files` beside the wiki file. "Download" gives the wiki file alone,
and the page then says so. With Native Saver Tiddlers, it also says when the wiki file does not
have the last changes: open the wiki, save it, then download it again. Its "Remove" deletes it,
with its files and backups. Checked in Chrome only: see `TESTING.md`.

Every wiki opened in the loader can read and change the folders of the others. Install only
plugins you trust. Any page of the loader's site can too: for the loader above, every page of
`designthinkerer.github.io`, this project's and its maintainer's other ones.

## A loader of your own

On a site of its own, no other page can read your folders.

1. Create a GitHub repository for the loader alone and publish it with GitHub Pages, on a site
   of its own: an organization's site or a custom domain, rather than `<user>.github.io`, which
   your other repositories share.
2. Copy the files of `loader-VERSION.zip`, from a
   [release](https://github.com/DesignThinkerer/TW5-browser-nativesaver/releases), into it.
3. Open its page, e.g. `https://<org>.github.io/`, and add your wikis as above.

# The plugin

## Installing

Drag the plugin into your wiki, from the
[project site](https://designthinkerer.github.io/TW5-browser-nativesaver/), a
[release](https://github.com/DesignThinkerer/TW5-browser-nativesaver/releases) or the
[demo wiki](https://designthinkerer.github.io/TW5-browser-nativesaver/demo.html), then save
and reload. A new version replaces the old one and keeps your settings.

From 0.23.0, new versions also arrive in TiddlyWiki: Control Panel, Plugins, "Get more
plugins", then "Native Saver" ("HTML Native File System Saver" up to 0.39.0). It needs a
connection to the project site.

## Using it

- The first save asks for the wiki file. Chrome needs a click for that, so when the wiki
  opens, a dialog offers "Choose the wiki file".
- When a save needs you, the wiki stays unsaved and a dialog says what to do, once for the
  saves TiddlyWiki makes after edits. Only the save button opens a file picker, Chrome's
  permission prompt or a question.
- The dialog's buttons open the file picker or Chrome's permission prompt at once, before the
  wiki is rendered for saving. Chrome only opens them within a few seconds of a click, which a
  big or password-protected wiki can exceed.
- The dialog works from the keyboard: Tab stays inside, and Esc closes it. The focus starts on
  its main button, or on its text when it opens by itself, e.g. after an edit: a key typed
  meanwhile presses nothing.
- "Forget the file" makes the next save ask for the file; other wikis keep theirs. A file that
  was moved or deleted is forgotten too.
- Settings and status are in the plugin's settings tab, and in Control Panel, Saving.

## Remembering the file

Over http(s), the file is remembered between visits. Chrome may ask for permission again;
"Allow on every visit" stops it asking.
The memory and the permission belong to the whole site: every page served from
`localhost:8000`, e.g., can write to the file. Serve the wiki on a port used only for it.

From disk (`file://`, or `content://` on Android), enable "Remember the wiki file between
visits", in the dialog that asks for the file or in the settings. Otherwise each visit asks for
the file again. This has a risk: Chromium browsers treat every page opened from disk as the
same origin, so an untrusted HTML file you open from disk could then write to your wiki (when
it saves to the folder, to the whole folder). Chrome also asks for permission again on each
visit: it does not keep "Allow on every visit" for a page opened from disk. Serving the wiki
folder from a local web server (e.g. `python3 -m http.server --bind 127.0.0.1`) avoids both.
The loader avoids both too, without a server: see "Opening wikis in the loader". The settings
of a wiki opened from disk link to it.

## The wiki's folder

With "The folder that holds it", in the settings or in the dialog that asks for the file,
saving asks for the folder that holds the wiki file instead of the file. Backups need the
folder, and so do plugins that write files beside the wiki, such as Native Saver Companion.

The wiki can then read and write the whole folder, subfolders included, and so can other
plugins in it (see "For other plugins"). Choose a folder that holds only the wiki.

The wiki file in that folder is the one named in "Wiki filename", else the one in the page's
address. A wiki opened from disk at an address without a name, as on Android, is the file with
the mark of its last save, whatever its name and the wiki's title. Without that mark, the
plugin asks before it saves to the only HTML file there, and asks for "Wiki filename" if there
are several. Only a wiki from a website, which has no file yet, is named after its title.
A "Wiki filename" that does not end with `.html` or `.htm` is not used. Once the wiki file is
known, the settings show its name, and "Change" opens the field.

## Backups

With "Keep backups", shown once the folder is selected, a save also writes a copy to
`backups/{wiki name}/` in the folder, such as
`backups/notes/notes.2026-11-29T10-15-00-000Z.html` (UTC). The first save at least 10 minutes
after the last backup makes the next one ("Minutes between backups"; 0 makes one at each save):
the saves in between write only the wiki file, which is faster. 20 are kept, spread over time:
close together for recent saves, further apart for older ones, back to the first. When there
are too many, the backup whose neighbours are closest together for their age goes first, so the
last save before a break, such as yesterday's, stays. 0 keeps all. A lower "Backups to keep"
deletes the others at the next backup: the settings say how many as you type it. Other files
are never deleted.

With "Compress backups", enabled by default, a backup is a page that holds the wiki compressed,
about a quarter of its size, and unzips it as it opens, in Chrome 80, Firefox 113, Safari 16.4
and later. Dropped onto a wiki, a backup imports as a single tiddler: to take tiddlers from one,
open it first. A backup that compression would not make smaller, e.g. of a tiny wiki, is a
plain copy. With the setting disabled, the next backups are plain copies: a text editor reads
them, and a damaged byte spoils only itself, where in a compressed backup it spoils the rest of
the wiki.

Inside, the wiki is gzip in base64. Without a browser, either command gets it out:

```sh
sed -n 's/.*<script id="nativesaver-backup" type="application\/octet-stream">\([^<]*\)<\/script>.*/\1/p' backup.html | base64 -d | gunzip > wiki.html
```

```sh
python3 -c "import re,sys,base64,gzip;t=open(sys.argv[1]).read();sys.stdout.buffer.write(gzip.decompress(base64.b64decode(re.search(r'octet-stream\">([^<]*)<',t)[1])))" backup.html > wiki.html
```

The settings show the backups as a tree, like the Explorer in TiddlyWiki's sidebar: the
folders from the one you chose down to the backups, then the files, with their size. Clicking
a file opens it in a new tab. That tab is a copy to look at: in it the plugin does not save,
and saving downloads the copy as TiddlyWiki does on its own. For a wiki opened from disk, or
served from its folder by a web server, the tab is the backup file itself, and its address
shows where it is. For a wiki from a website, the backup is read from the folder.

## Special cases

- **A file changed elsewhere.** Keep "Ask before replacing a file changed elsewhere" on. If
  the file has changes the page lacks, saved from another tab or because the page is an older
  copy, the dialog lets you save to a different file or replace it. It lists the tiddlers
  changed in the file and on the page, and says which are new or deleted. In the dialog, a
  title opens its tiddler, and the settings list them all. "Export this page's changes"
  downloads this page's as JSON, to drag into the wiki after "Reload": the tiddlers it deleted
  are not in it. When the page changed nothing, "Reload" is the main button. When none changed
  on both sides, "Combine and save" takes the file's changes into the page, then saves both. A
  tiddler open for editing counts as changed on the page. A plugin, a module or the settings of
  Native Saver changed in the file need a reload instead. It and "Replace" first keep the
  file's version: as a backup, or without backups as a download named
  `wiki.replaced-<time>.html`. If the file changes again before it is written, nothing is
  replaced, and the dialog shows again. Each save puts a `<meta name="tw-nativesaver-revision">`
  mark at the top of the file to tell versions apart.
- **Two tabs** of the same wiki over http(s) stay in sync while "Keep open tabs in sync" is
  enabled (by default): tiddler creations, edits and deletions appear in the other tabs without
  marking them dirty, open tiddlers and UI state stay separate, a tiddler open for editing shows
  "Being edited in another tab" elsewhere, a save advances the other tabs' baseline, and a saved
  plugin or script offers "Reload". So does a save with another password, or without the one the
  other tabs have: they do not take it, and their own saves stop until they are reloaded. A draft
  and the saver's settings stay in their tab: a tab that changed one stays unsaved while the
  file, saved from another tab, lacks it. From disk (`file://`), or with the setting disabled, two tabs
  save one at a time: the second finds the first one's changes and asks, instead of replacing
  them. A tab that comes back into view tells at once when the file changed meanwhile, in another
  tab or by a sync tool, before you edit an old version.
- **A wiki from a website**, such as the demo, is the website's version again after a refresh.
  The dialog says so: your saved version is in the file, and you carry on by opening it.
- **A file opened on Android** (`content://`) has an address without a folder, and sometimes
  without a filename: the plugin saves without them, and the companion moves nothing there.

## Other servers that take PUT

Where the web server that sent the page takes PUT at its address, the plugin saves there as in
the loader: [TiddlyStow v2](https://btheado.github.io/tiddlystow/v2), WebDAV servers, and any
server made for TiddlyWiki's own saver for http(s). The plugin asks with OPTIONS, as that saver
does, and looks for a `DAV` header. A server that gives no `ETag` cannot refuse a save over a
version the page does not know: the settings say "This server does not check saves", and the
plugin reads the start of the file before each save instead.

A save counts only when the server answers 200, 201 or 204 at the wiki's own address: not when
it only accepts the save (202), nor when it sends it to another address, e.g. to a login page.
Where the answer has no `ETag`, the plugin asks for the file with `HEAD`. A file with the
`ETag` it had, or none, and not the size of what was sent, was not written: something else
answered, e.g. a login page in front of the server. The files beside the wiki, e.g. the
backups, count as written or deleted with the same three answers.

The backups, and the companion's list of unused files, need the list of a folder. The plugin
asks for it as the loader gives it, then with `PROPFIND`, as a WebDAV server gives it. Where the
server gives neither, the settings say that no backups are kept. A WebDAV server takes no file
in a folder it lacks: `backups` and the companion's `files` are created first, with `MKCOL`.
Tried with Apache, nginx with its `dav-ext` module, rclone and WsgiDAV. Apache gives a weak
`ETag` for a second after a save: a save within that second stops as a conflict.

# Moving images out of the wiki

An optional plugin, Native Saver Companion
(`$:/plugins/theophile.dev/nativesaver-files`), moves images and other files out of the wiki,
into a `files` folder beside it. Each tiddler then points to its file, and the wiki file gets
smaller. It comes from the same places as this plugin: the project site, a release, or "Get
more plugins".

It needs this plugin, saving to the wiki's folder or by PUT to a server such as the loader, and
the File Uploads plugin by Saq Imtiaz (`$:/plugins/commons/file-uploads`), which finds the
tiddlers to move: by default the binary ones of 100 kB and more. In "Get more plugins", then
"Native Saver", the companion is listed under File Uploads, and installing it installs the
three plugins. File Uploads is also in its author's
[SQ Plugin Library](https://saqimtiaz.github.io/SQPL/), which the companion adds to "Get more
plugins".

The companion sets up File Uploads itself: it selects "nativesaver" as the uploader, and
disables the automatic uploads, which it starts once the files can be written. File Uploads
calls them uploads: here, the files are moved out of the wiki. What is left:

1. In the companion's settings, click "Choose the wiki folder", then allow access. The wiki is
   saved there, and the files are moved. In the loader, there is nothing to choose: the files
   go beside the wiki by PUT, under `files`. With another folder in the settings, nothing is
   moved there, and the settings say so.
2. Save again. The wiki file is now smaller.

A file is named after its tiddler's title, such as `files/photo.png`. A tiddler is emptied only
once its file is written. A file is never replaced: beside another file with its name, the new
one is `photo-2.png`. It is never deleted, even when its tiddler is: "List unused files", in
the companion's settings, names those no tiddler points to, with their size, to delete by
hand. Wikitext, a backup, or another wiki in the folder, can still use them. "Put the files
back into the wiki" asks first, with the number of files and their size. It puts each file
beside the wiki back into its tiddler, after disabling moving files out.

A file that cannot be written, e.g. under a name the folder refuses, does not hold back the
others. An alert says so once, and the companion's settings list it with the reason. It is
tried again when its tiddler changes, when the folder does, or with "Try again".

To try it, the
[demo wiki](https://designthinkerer.github.io/TW5-browser-nativesaver/demo.html) has the three
plugins, set up: save it into a folder with "Choose the wiki folder", then open that copy.

- The wiki has to be opened from disk on a computer, served from its folder by a web server,
  or opened in the loader. Elsewhere, such as on Android, nothing is moved.
- The files are not encrypted, also when the wiki has a password: they open without it. An alert
  says so once, and the settings do too.
- The `files` folder has to move with the wiki file.
- Backups do not hold the files. A backup opened from the `backups` folder does not show them,
  but one opened in the loader shows those in `files`.

# Saving each tiddler to a file

An optional plugin, Native Saver Tiddlers (`$:/plugins/theophile.dev/nativesaver-tiddlers`),
saves each tiddler to a file of its own, in a folder beside the wiki. It is experimental: keep
backups. It comes from "Get more plugins", then "Native Saver", from the project site, or from
a release, as `nativesaver-tiddlers-X.json`. It does nothing until you select it in its
settings.

- A save writes only the tiddlers that changed, a few seconds after an edit. TiddlyWiki no
  longer builds the whole page after each one.
- Git and sync tools see which tiddlers changed.
- The wiki file stays a complete wiki, which opens anywhere. It is saved less often: every 10
  minutes and each time the tab is hidden, when a tiddler changed, and at once when a plugin
  did.

```text
notes/
├── notes.html        the wiki file, with the list of the files it is up to date with
├── tiddlers/         one file per tiddler: HelloThere.tid, $__SiteSubtitle.tid...
├── drafts/           the tiddlers being edited
├── backups/notes/    Native Saver's dated copies of notes.html
└── files/            the companion's images
```

It needs Native Saver, saving to the wiki's folder, or by PUT to a server that takes files
beside the wiki, such as the loader.

1. Install the plugin, then save and reload.
2. In the plugin's settings, select "Save each tiddler to a file of its own", then save and
   reload again.
3. The dialog now asks for the wiki's folder: the plugin has set "Save to" to the folder. Click
   "Choose the wiki folder", then allow access. In the loader, there is nothing to choose.
4. Every tiddler and every draft is written to its file, then the wiki file is saved. In a
   folder that already has other tiddler files, the plugin asks first: see below.

A wiki that saved its tiddlers to files with 0.49 goes on: its setting is selected.

The plugin's settings say where the tiddlers go, or why the wiki stays one file.

Tiddlers go to `tiddlers` and drafts to `drafts`, as `.tid` files: text, whatever the tiddler's
type, e.g. a stylesheet or a Markdown note. An image kept in the wiki is a `.json` file, with
any tiddler that has fields a `.tid` cannot hold. Plugins and modules stay in the wiki file
only, with raw markup, startup actions, and the settings of the three plugins: no file holds
code, and code is never read from a file.

## Changes made elsewhere

As the wiki opens, it takes in the files changed since it was saved: edited, added or deleted,
e.g. by Git or on another device. In the loader, it does so before it shows. From disk, it
opens from the wiki file, and takes them in once you allow access. A change made to a file
while the wiki is open comes in the next time it opens.

A file changed elsewhere is never replaced by an edit of this page. The file's version comes
into the wiki, this page's version is kept as a tiddler named after it, e.g.
"HelloThere (conflict 2026-12-01 10-30-00)", and an alert says so. Compare the two, then delete
one. Another tab of the wiki counts as elsewhere when this page does not have its edits: from
disk, or with "Keep open tabs in sync" disabled.

A tab that opens beside another one reads the files itself. The tabs already open send it only
what the files did not have before it opened.

The first time, in a folder that already has other tiddler files, e.g. those of another wiki,
the plugin asks before it loads them: an alert sends to its settings, which have two
buttons. With the first, each file replaces its tiddler in the wiki, the wiki's version is
kept as such a copy, and the tiddlers that only the wiki has are written. With "Keep the
wiki's", nothing is written: the wiki stays one file, and asks again the next time it is
opened. Files that hold the wiki's tiddlers as they are need no question. A draft in the folder
replaces the wiki's draft of the same title, which is first kept in a file in `backups`. A wiki
file that was saved with its tiddler files, as in a clone of the whole folder, just takes in what
changed.

A wiki file opened in a folder without its tiddler files, e.g. a copy sent to someone, keeps
its tiddlers and writes them there.

A backup put back in place of the wiki file is older than the tiddler files, which would undo
it. The plugin asks first, with an alert that sends to its settings:

- "Keep the backup's tiddlers": the files go back to them, and those added since are deleted.
  What they had is first kept in one file, `backups/replaced-tiddlers.<time>.json`: drag it into
  the wiki to get a tiddler back.
- "Load the newer tiddlers": the wiki takes the files in. A tiddler or draft that you edited
  since you put the backup back, and that a newer one replaces or deletes, is first kept in such
  a file too.

Until then, no tiddler file is written, the wiki stays one file, and over http(s) its tab is not
in sync with the others. Where no file is newer than the backup, it does not ask: your edits go to
their files. A backup made before 0.55.0, or a copy of the wiki file that you made
yourself, does not ask: move `tiddlers` and `drafts` out of the folder first, and the wiki writes
its own there.

## Git and sync tools

- Add `drafts/` to `.gitignore`.
- Commit `tiddlers/` as often as you like, and the wiki file rarely, e.g. after installing a
  plugin: it is large, and changes at each save. An older wiki file takes in the newer tiddler
  files as it opens.
- A sync tool, such as Syncthing, Dropbox or Nextcloud, syncs the folder as it is. Close the
  wiki on one device before editing on another, or expect conflict copies. The conflicted copy
  a sync tool leaves beside a file comes in as a copy of its tiddler too.
- Not tried yet in a folder that OneDrive or iCloud keeps online only.

## TiddlyWiki on Node.js

The plugin is not compatible with TiddlyWiki on Node.js.

- In a wiki that TiddlyWiki on Node.js serves, the plugin does nothing: the server saves each
  tiddler, and the plugin's settings say so. The same goes for a wiki that syncs its tiddlers
  with another server.
- Do not serve `tiddlers` with TiddlyWiki on Node.js. It saves some tiddlers its own way, e.g.
  an image as `photo.png` and `photo.png.meta` in place of `photo.png.json`, and the plugin
  cannot read those.
- Where `tiddlers` has such a file, a subfolder or `tiddlywiki.files`, the plugin stops: it
  reads and writes nothing there, the wiki stays one file, and the plugin's settings say so.
  What TiddlyWiki on Node.js changed stays in its files.
- To go on with the plugin, move the wiki file to a folder of its own: the plugin writes every
  tiddler there.

## Disabling it

Clear "Save each tiddler to a file of its own" in the plugin's settings. The wiki is saved as
one file, as before. No file is deleted. To enable it again, select it: the edits made
meanwhile go to their files, and the files changed meanwhile come in. A wiki opened while it
was disabled needs a save and a reload first.

## Limits

- The wiki has to be opened from disk on a computer, served from its folder by a web server,
  or opened in the loader. Elsewhere it stays one file, and the settings say so: on Android, on
  [TiddlyStow v2](https://btheado.github.io/tiddlystow/v2), which takes PUT at the wiki's
  address only, and on a WebDAV server, where the plugin has not been tried.
- A wiki with a password stays one file. Files written before it had a password are not encrypted.
  An alert says so once.
- The `tiddlers` and `drafts` folders have to move with the wiki file.
- Backups are copies of the wiki file: they do not hold the edits made since it was last saved.
- Opening reads the size and the time of each file: about 2 s for 5,000 files from disk.

# Roadmap

- Ideas and bugs go to the
  [issues](https://github.com/DesignThinkerer/TW5-browser-nativesaver/issues).

# Development

Needs Node.js 22 or later. Run `npm install` first.

## Building

Run `npm run build`. It compiles the TypeScript in `src/`, `companion/` and `tiddler-files/`,
without its comments, and writes the three plugins to `dist/`:
`$__plugins_slaymaker1907_browser-nativesaver.json`,
`$__plugins_theophile.dev_nativesaver-files.json` and
`$__plugins_theophile.dev_nativesaver-tiddlers.json`, which you can drag into a wiki.

Each file in `src/` is one TiddlyWiki module: `saver.ts` is the saver, and the others are the
libraries it requires. The header of each says what it holds.

`companion/` is the companion plugin, Native Saver Companion: `uploader.ts` writes the files
for the File Uploads plugin, through the storage `wikiStorage()` gives, and `startup.ts` starts
its uploads when the files beside the wiki can be written. Two `config-*.tid` set File Uploads
up, as shadows: its uploader, and its automatic uploads off. `library.tid` adds the plugin
library that has File Uploads. Its version is this plugin's, from `src/plugin.info`.

`tiddler-files/` is the tiddler files plugin, Native Saver Tiddlers: `adaptor.ts` is the sync
adaptor, which TiddlyWiki's syncer calls for each tiddler that changed, `reconcile.ts` brings
the wiki and the files together as the wiki opens, `adopt.ts` does so the first time, in a
folder that may have other tiddler files, `peers.ts` is what the tabs of one wiki tell each
other of the files they wrote, `open.ts` and `open-hook.ts` are the script
in `<head>` that reads the changed files before TiddlyWiki starts, and `manifest-macro.ts`
writes that script and the list of files at each save. Its version is this plugin's too.

## Testing

Run `npm test`. It compiles the TypeScript and runs the `node:test` suites in `test/`:

- `saver.test.mjs`, `location.test.mjs`, `conflict.test.mjs`, `backups.test.mjs`,
  `put.test.mjs`, `storage.test.mjs` and `tabs.test.mjs` run the saver against `test/harness.mjs`, a fake
  browser modelled on the File System Access and File System specs: the pickers need a recent
  click, `getFile()` only checks permission while `createWritable()` can ask again, and writes
  replace the file on close. Its `fetch()` is a web server: a website, a server of files only,
  or one that takes PUT as the loader does. They cover saving with its status and dialog;
  choosing and remembering the file or the folder; the check before a save, with the revision
  mark; the backups; saving by PUT; the files beside the wiki, through the handle and by HTTP.
- `tiddlywiki.test.mjs` builds the plugin file and loads it into TiddlyWiki: it registers, and
  its pages render with the status. It does so on the current version (the `tiddlywiki` npm
  package) and on the oldest the plugin supports (`tiddlywiki-oldest`, which must match
  `core-version` in `src/plugin.info`).
- `browser.test.mjs` saves a real single-file wiki in Chrome (`playwright-core`). Chrome's
  picker cannot be automated, so it returns a file from the browser's private storage
  instead. It uses the Chrome at `CHROME_PATH` or a usual install location, and is skipped
  without one. It also runs the saver, the companion and File Uploads together: in the demo,
  saved with backups and then served from its folder, an image is moved beside the wiki. And
  it follows the demo's note on the tiddler files plugin: selected, then saved to a folder and
  opened from it, each tiddler gets its file.
- `plugin.test.mjs` checks the tiddlers and the modules of the three plugins, and
  `package.json`.
- `companion.test.mjs` loads the companion into TiddlyWiki, current and oldest
  (`companion-oldest.test.mjs`), with File Uploads for its settings. They call the uploader as
  File Uploads does, on the saver's storage over the fake folders and the fake server of
  `test/harness.mjs`, and read the messages the companion sends to it.
- The `tiddler-files` tests run the tiddler files plugin on the current TiddlyWiki and the
  oldest: its files and their names, against TiddlyWiki on Node.js (`tiddler-files.test.mjs`);
  the sync adaptor, with TiddlyWiki's own syncer, over the fake folder and the fake server
  (`-adaptor`), with enabling and disabling it, a folder that already has tiddler files, and
  one with what only TiddlyWiki on Node.js reads;
  the script in `<head>` and the check as the wiki opens (`-open`); what its settings are told,
  and a wiki file that came without its tiddler files (`-switch`); two tabs of one wiki, in
  sync and not (`-tabs`); the plugin as it
  is built, with its settings and its readme (`-plugin`); and in Chrome, through the handle
  of a folder the wiki is served from, in a wiki that TiddlyWiki on Node.js serves, and beside
  the tiddlers that server wrote (`-browser`). `loader.test.mjs` runs it in the loader.
- `release.test.mjs` checks the release notes made from `CHANGELOG.md` and the Release workflow.
- `loader.test.mjs` runs the loader (`loader/`) in Chrome, served as GitHub Pages serves it:
  adding a wiki, its address and the files beside it, saving a wiki without the plugin and
  one with it, by PUT, the companion moving an image beside the wiki, "Install app", and a
  hard reload. Its picker gives a folder of the browser's private storage; one test drops a
  folder of the real disk instead.
- `docs.test.mjs` checks the project site as it is deployed: the plugin download matches the
  sources, the page's metadata and links are complete, and in Chrome the page loads without
  errors, fits a 320 px screen, and its save example, download and demo link work. Served as
  GitHub Pages serves it, the loader at `loader/` opens a wiki, which comes back after a hard
  reload, and its service worker stays out of the rest of the site.
- `library.test.mjs` checks the demo wiki, which is the plugin library: it is on the oldest
  TiddlyWiki, the bytes its index names are the three plugins and File Uploads, and in Chrome a
  wiki finds a later version of each plugin in it and installs it. The demo has File Uploads,
  which the companion sets up, and opened from the website it moves nothing. In a wiki without
  the plugins, installing the companion from the library installs the three, and installing
  the tiddler files plugin installs the saver. In the demo that plugin starts nothing.

The test files run side by side on what `npm test` compiled, so none of them compiles again.

The tests run on GitHub for every push to `main` and every pull request.

They cannot reach Chrome's real file picker and permission prompt, files on a real disk, Edge
or Android. [TESTING.md](TESTING.md) lists what to check by hand before a release.

## What Chrome keeps

Found by hand in Chrome on Linux, in December 2026. The tests cannot show it: headless Chrome
does not keep access between visits.

- Access to a file or folder lasts while a tab of the page is open. A reload keeps it.
- Over http(s), "Allow on every visit" keeps it between visits, and after a restart. The site
  stays in `chrome://settings/content/filesystem` once its tabs are closed.
- From disk (`file://`), Chrome offers "Allow on every visit" but does not keep it. `file:///`
  leaves that list when its last tab closes, and the next visit asks again. Every page opened
  from disk shares that one origin, which may be why. No setting, flag or policy that we know
  of changes it. A local web server avoids it. Android (`content://`) is not checked.
- On a later visit, Chrome's prompt names the file or folder "from the last time you visited
  this site": the handle kept in IndexedDB still works, only the access is gone.
- `requestPermission()` needs a click only when access is "prompt". Otherwise it answers at
  once with the current state, without a prompt. `test/harness.mjs` does the same.
- The loader's service worker writes through the handle the loader page kept in IndexedDB.
  After a restart of Chrome, with "Allow on every visit", it opens and saves the wiki at once,
  in a tab or as an installed app. Android is not checked.
- Read in Chromium's source, not tried: Chrome drops an access once no page or worker has a
  handle of the folder. A handle read from IndexedDB then gets it back without a click on a
  computer, while a tab of the site is open, but not on Android. A service worker cannot ask.
  So `sw.js` keeps the folder last read for each wiki while it runs, and the loader page keeps
  the folders of its list while it is open.

## The loader

`loader/` is the loader of
[#110](https://github.com/DesignThinkerer/TW5-browser-nativesaver/issues/110). Run
`npm run loader`, then open http://localhost:8080/loader/ in Chrome.
`scripts/serve-loader.mjs` serves it as GitHub Pages serves a repository of its own:
`404.html` answers any address without a file. The project site serves it at `loader/`:
`npm run build-site` puts `404.html` at the site's root, the only one GitHub Pages uses, with
its link to `loader/` for any address that is not a wiki's.

- `index.html` adds a wiki: a folder, its wiki file, and a name, e.g. `notes`. It keeps them
  in IndexedDB. Its stylesheet, with the site's colours, is the one of `404.html` and of the
  pages `sw.js` makes (a test): the three are edited together. The site's fonts come from its
  `fonts/`; a loader of its own, without them, uses the system font.
- `sw.js` serves the wiki at `w/notes/notes.html`, and `w/notes/` leads there. The files beside
  it are served too. It is a file server with rules, in the shape of TiddlyStow v2, so that the
  plugin speaks one dialect to both loaders:
  - Only the wiki's own address answers a saver for http(s), TiddlyWiki's own or the plugin's
    (`OPTIONS` with `DAV`, then `PUT` with `If-Match`; a file that is gone is created again,
    unless `If-Match` names a version), and links to the wiki's manifest.
  - Under `files/`, `PUT` creates a file (201) or replaces it (204); with `If-None-Match: *`, an
    existing file is kept (412). File Uploads' PUT uploader sends no header, so that a file
    imported again under its title replaces the old one.
  - Under `backups/`, `PUT` only creates (201; 412 for a file that exists, whatever the headers),
    and `DELETE` deletes a dated backup, `backups/<stem>/<stem>.<time>.html` (204, or 404),
    refusing any other name (403). Backups stay the plugin's job: the worker makes none.
  - The folders on the way are created. A failed write aborts its writable, and a file it was
    creating is removed.
  - A folder's address, with its slash and `Accept: application/json`, lists it:
    `[{ kind, name, size, lastModified }]`, folders first, names in order. Without that
    `Accept`, a folder has no file (404), and the wiki's folder opens the wiki.
  - `GET` and `HEAD` of `backups/<name>/files/<file>`, where there is no such file, give
    `files/<file>`: a backup opened at its address shows the files beside the wiki. A listing or
    a write there is the folder's own.
  - Everything else is read-only: `PUT` and `DELETE` elsewhere are 405, with `Allow`. A name is
    never `.`, `..` or two parts.

  While Chrome asks again for access, the wiki's address shows "Allow access" instead, and a
  request that Chrome does not allow is refused (403): the text says to allow it on the loader
  page, in another tab, which looks again each time it is shown. The manifest's icon is the
  wiki's favicon, which `w/notes/favicon.ico` serves: the file `favicon.ico` beside the wiki,
  else its `$:/favicon.ico`, read from the tiddler store of TiddlyWiki 5.2.0 and later. Without
  either, it is `icon.svg`. It also keeps a copy of `index.html` and `icon.svg`, used when the
  network fails: the loader page opens offline, but a hard reload, which bypasses the service
  worker, still needs the network.
- `404.html` brings a hard reload, which bypasses the service worker, back to the wiki.

In the plugin, `src/server.ts` asks the server, once per visit, whether it takes PUT at the
page's address (`OPTIONS`, with a `DAV` header in the answer), as TiddlyWiki's own saver does:
the loader, TiddlyStow v2 and WebDAV servers do. Saves wait for the answer, three seconds at
most. `src/put.ts` then saves by PUT, with the `ETag` the page knows as `If-Match`. Before a
save, `HEAD` gives the file's `ETag`: another one means the start of the file is read for its
revision mark, and another mark is a conflict, shown in the plugin's dialog; after a save,
another size (`Content-Length`) is a conflict whatever the mark says, as in a folder. A server
that gives no `ETag` has the start of its file read before each save. The server serialises the
saves and refuses one over another version (412), so there is no lock. The plugin's remembered
file is neither read nor written there, and no picker opens. The backups and the files of other
plugins go beside the wiki through `src/storage.ts`, one interface over the folder's handle and
over HTTP: a write is `PUT` with `If-None-Match: *` after a `HEAD`, a listing `GET` on the
folder with `Accept: application/json`, else `PROPFIND` with `Depth: 1` (`src/listing.ts`), a
delete `DELETE`. Where the server lists neither way, no backups are kept, and the settings say
so. A server that has listed a folder and then refuses fails the save instead.

A backup opened in a tab is a copy (`isBackupCopy`), and the saver is not created there. Over
http(s), `src/backup-copy.ts` takes the saves in its place, ahead of TiddlyWiki's own savers:
its saver for http(s) saves a page to its own address where the server takes PUT there, as a
WebDAV server does at every address, and so the copy over the backup. The saves after edits do
nothing, and the save button goes to TiddlyWiki's download saver.

The tests cannot grant writing to a real folder, nor restart Chrome: see "What Chrome keeps"
and [TESTING.md](TESTING.md).

## The project site

`docs/` is the project site: `index.html` is the landing page, `browser-nativesaver.json` the
plugin file it offers for download, `nativesaver-files.json` the companion's, and
`nativesaver-tiddlers.json` the tiddler files plugin's.
`settings.webp` and `conflict.webp` are its screenshots of the settings and of the dialog on a
conflict: when they change their look or their words, `npm run screenshot` retakes both in
Chrome.

The Pages workflow publishes it on every push to `main`, with the loader in `loader/`, its
`404.html` at the root, and `demo.html`: a demo wiki with the three plugins, on the oldest
TiddlyWiki they support. `npm run build-site` writes the same site to `dist/site`, and
`npm run site` builds it and serves it at http://localhost:8080/TW5-browser-nativesaver/, as
GitHub Pages does (`scripts/serve-site.mjs`). The demo is built from `demo/`, and is also the
plugin library: it is rendered with the
[single-file-library](https://github.com/DesignThinkerer/inplace-upgrade) plugin, which notes
at the top of the file where each plugin is, so that a wiki fetches only that part. That plugin
is left out of the file, so a copy saved from the demo is a plain wiki.

The demo also has the File Uploads plugin, with the companion's uploader selected and its
automatic uploads disabled, so that a copy of the demo moves files out as it is.
`demo/tiddlers/file-uploads.json` is File Uploads 0.1.8 by Saq Imtiaz, unchanged, as his
[plugin library](https://saqimtiaz.github.io/SQPL/) gives it. Its
[repository](https://github.com/saqimtiaz/tw5-file-uploads) states the BSD-3-Clause licence.

The plugin library offers File Uploads too. The companion names it as its `parent-plugin`,
so TiddlyWiki lists the companion under it, and installs it with the companion. When File
Uploads has a new version, update the copy: TiddlyWiki lists as an update any version that
differs from the installed one, an older one included.

After changing a plugin, run `npm run update-docs`. It rewrites the three plugin files in
`docs/`. A test fails if one is out of date.

The demo has the tiddler files plugin with its setting cleared, as it ships: the demo is one
file. The library lists it at the top, and installing it installs the saver, its dependent.

## Releasing

Set the version in `src/plugin.info`, `package.json` and `docs/index.html` (tests check
that they match), describe the changes under a `## VERSION` heading at the top of
`CHANGELOG.md`, and run `npm run update-docs`. Merging that into `main` deploys the site, so
wikis are offered the new version by the plugin library from then on. The merge also publishes
the release: when the version on `main` has no release yet, the Release workflow runs the tests
and publishes a GitHub release named after the version and tagged, for example, `v0.10.0`,
with the plugin file attached as `browser-nativesaver-VERSION.json`, the companion as
`nativesaver-files-VERSION.json`, the tiddler files plugin as
`nativesaver-tiddlers-VERSION.json`, and the loader as `loader-VERSION.zip`. Pushing that tag by
hand does the same. The notes are made from that section of `CHANGELOG.md`;
`node scripts/plugin-files.mjs release-notes VERSION` shows them.

## For other plugins

A plugin that writes files beside the wiki, such as images taken out of it, gets them from
this one:

```js
const { wikiFolder, wikiStorage, withWikiSaveLock, isPeerChange } =
    require("$:/plugins/slaymaker1907/browser-nativesaver/folder.js");
const storage = await wikiStorage(); // the files beside the wiki, or null
await storage.write("files/photo.png", blob); // a string or a Blob; never replaces a file
const created = await storage.put("tiddlers/Note.tid", text, null); // create only; ConflictError if there
const updated = await storage.put("tiddlers/Note.tid", next, created); // replace if still `created`
const can = await storage.canWrite("files/photo.png"); // false where the server takes no file there
const entries = await storage.list("files"); // [{ kind, name, size, lastModified, etag? }], folders first
const file = await storage.read("files/photo.png"); // a File (with file.etag on a server that sends one)
const entry = await storage.entry("files/photo.png"); // { kind, name, size, lastModified, etag? }
await storage.delete("tiddlers/Note.tid", updated); // or storage.delete(path) unconditionally
const folder = await wikiFolder(); // a FileSystemDirectoryHandle, or null
```

`wikiStorage()` gives the files only when a file written there can be opened from the wiki by
a relative address. On a web server that takes PUT, such as the loader, the server holds the
folder: the storage writes by HTTP, and `wikiFolder()` is `null`. There, `list()` asks as the
loader answers, then with `PROPFIND`, as a WebDAV server answers. Elsewhere, the storage is the
folder's handle, which `wikiFolder()` gives: this plugin saves to the folder that holds the
wiki, with or without backups, Chrome already allows writing to the folder, and the page's
address reaches it (`file://`, or a web server that serves the folder). A path is a list of
names with `/` between them, from the wiki's folder; a failure is a `NotFoundError`, an
`ExistsError`, a `ConflictError` (`put()` or `delete()` found another version than expected), a
`NotSupportedError` (the server does not list its files), a `TypeError` (not a path of names,
or an empty `expected`) or, on a server that refuses, an `Error` with its answer. `put(path, content, expected?)` and `delete(path, expected?)` take
`null` (create-only on `put`, sending `If-None-Match: *` after `HEAD`) or `{ etag, size, lastModified, sha256 }`:
on a server, an `etag` (weak `W/` prefixes are stripped) is checked by `HEAD` first — for paths
that send `ETag` without checking `If-Match`, such as `files/` in the loader — and sent as
`If-Match` (enforced atomically by WebDAV servers, TiddlyStow v2 and the wiki file on the
loader; on a PUT server without ETags, conditional writes across browsers or devices are not
atomic). Through the folder's handle, or where the server gives no ETag, `size`, `lastModified`
(when `> 0`) and/or `sha256` (32 or 64 hex digits) are checked; `size` and `lastModified` alone
cannot catch a same-size edit within the disk's or HTTP header's timestamp resolution, whereas
`sha256` does. Omitting `expected` replaces or deletes unconditionally. Through the handle,
`put()` and `delete()` serialise writes per path within one tab; other tabs still coordinate
through `withWikiSaveLock(fn)`. Neither `wikiFolder()` nor `wikiStorage()` ever opens a picker
or a permission prompt: on `null`, call again later, e.g. when the tiddler
`$:/temp/plugins/slaymaker1907/browser-nativesaver/status` changes. `entry()` does not download
the file: on a server, it asks with HEAD, and reads the file only where the server compresses
it. `canWrite()` asks the server by OPTIONS: the loader takes new files under `files` and
`backups` only. It is `true` through the folder's handle, and where the server does not say.
This plugin writes only the wiki file and its `backups` folder there.

`withWikiSaveLock(fn)` runs `fn` under the Web Lock shared by tabs saving this wiki file
(skipped only where a PUT server checks ETags and so serialises writes itself); Web Locks are
not re-entrant, so `fn` must not `await` a save of the wiki. `isPeerChange(title)` is `true`
while "Keep open tabs in sync" applies an edit or deletion of `title` from another open tab and
throughout TiddlyWiki's `"change"` event for it (updating `$tw.syncer`'s `changeCount` via
`storeTiddler` when a syncer is active so the edit is not written a second time, while the
adaptor broadcasts the file's new revision once written). `askForWikiFolder()` asks on a user
click as the dialog's buttons do: it switches "Save to" from one file to the folder once a
folder is chosen (leaving "Save to" and the current file untouched if the picker is cancelled),
prompts for permission on a remembered folder or opens the folder picker when none is remembered
(or when the current folder does not hold this page), and returns whether `wikiStorage()` is
ready. A plugin that stores content tiddlers in files beside the HTML snapshot registers with
`registerTiddlerFiles({ isActive, isSnapshotOnly?, hasSnapshotConflict?, hasContentOfItsOwn?, onFolderReady?, snapshotIntervalMs?, writtenBefore? })`
(returning an unregister function), marks external file changes with `markSnapshotDirty()`, and
writes silent background snapshots with `saveSnapshot()` (`$tw.saverHandler.saveWiki({ method: "autosave" })`,
every 10 minutes by default and whenever the tab is hidden, respecting `$:/config/AutoSave` so
turning automatic saving off pauses background snapshots until a manual save, and never opening a
picker, prompt, dialog or alert; snapshot conflicts then count only when code or snapshot-only
tiddlers differ, or when `hasContentOfItsOwn()` says that the wiki file has content that no
tiddler file has). `writtenBefore(title, tiddler, time)` says whether the tiddler's file had this
page's version of it before `time` (as `Date.now()`), or was deleted by then when `tiddler` is
the last saved version of a tiddler deleted in this page: "Keep open tabs in sync" does not send
those to a tab that opened at `time`, which has read the files itself.
`$:/plugins/slaymaker1907/browser-nativesaver/merge.js` exports `Baseline`, `changesSince`,
`isCode`, `isContent`, `isSavedTiddler`, `isSnapshotOnly`, `readSnapshotFile`, `same` and
`snapshotCodeDiffers`.

A script that runs before TiddlyWiki defines its modules can read the remembered file or folder
handle directly from IndexedDB: database `FileHandles-QqiTNHy4qkN9TtIYbd5i` (version `1`),
object store `FileHandles`, under the key `CURRENT_FILE_HANDLE` followed by the lowercase hex
SHA-256 of `location.href.split("#")[0]`. If `onupgradeneeded` fires before this plugin has
created the database, abort the upgrade transaction (`request.transaction.abort()`) or create
the `FileHandles` object store so version `1` is not left without it.

To let the user choose that folder, transclude
`{{$:/plugins/slaymaker1907/browser-nativesaver/ui/folder}}`. It shows the folder's status.
When the plugin saves to the file only, it shows "Choose the wiki folder" instead, which
opens the picker and switches to the folder once it is chosen. That title does not change.
