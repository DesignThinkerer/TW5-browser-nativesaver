# TW5-browser-nativesaver

Native Saver is a TiddlyWiki plugin that saves a single-file wiki straight to its HTML file,
with Chrome's File System Access API. It is a fork of
[slaymaker1907/TW5-fsa-saver](https://github.com/slaymaker1907/TW5-fsa-saver) 0.7.1, unchanged
since February 2022.

This fork was made with Claude Fable 5.2 & Opus 5.5, guided and tested by its maintainer.

It needs TiddlyWiki 5.2.2 or later, and is tested in Chrome on a computer (86+). Edge 86+ and
Chrome on Android 132+ have the same file access and should work, but are untested. Other
browsers use TiddlyWiki's other savers.

Project site, with a live demo: https://designthinkerer.github.io/TW5-browser-nativesaver/

# Installing

Drag the plugin into your wiki, from the
[project site](https://designthinkerer.github.io/TW5-browser-nativesaver/), a
[release](https://github.com/DesignThinkerer/TW5-browser-nativesaver/releases) or the
[demo wiki](https://designthinkerer.github.io/TW5-browser-nativesaver/demo.html), then save
and reload. A new version replaces the old one and keeps your settings.

From 0.23.0, new versions also arrive in TiddlyWiki: Control Panel, Plugins, "Get more
plugins", then "Native Saver" ("HTML Native File System Saver" up to 0.39.0). It needs a
connection to the project site.

An optional plugin, Native Saver Companion, moves images out of the wiki: see "[Moving images
out of the wiki](#moving-images-out-of-the-wiki)".

# Using it

- The first save asks for the wiki file. Chrome needs a click for that, so when the wiki
  opens, a dialog offers "Choose the wiki file".
- When a save needs you, the wiki stays unsaved and a dialog says what to do, once for the
  saves TiddlyWiki makes after edits. Only the save button opens a file picker, Chrome's
  permission prompt or a question.
- The dialog's buttons open the file picker or Chrome's permission prompt at once, before the
  wiki is rendered for saving. Chrome only opens them within a few seconds of a click, which a
  big or password-protected wiki can exceed.
- The dialog works from the keyboard: the focus starts on its main button, Tab stays inside,
  and Esc closes it.
- "Forget the file" makes the next save ask for the file; other wikis keep theirs. A file that
  was moved or deleted is forgotten too.
- Settings and status are in the plugin's settings tab, and in Control Panel, Saving.
- Keep "Ask before replacing a file changed elsewhere" on. If the file has changes the page
  lacks, saved from another tab or because the page is an older copy, the dialog lets you save
  to a different file or replace it. "Replace" first keeps the file's version: as a backup,
  or without backups as a download named `wiki.replaced-<time>.html`. Each save puts a
  `<meta name="tw-nativesaver-revision">` mark at the top of the file to tell versions apart.
- Two tabs of the same wiki save one at a time: the second finds the first one's changes and
  asks, instead of replacing them.
- A wiki from a website, such as the demo, is the website's version again after a refresh. The
  dialog says so: your saved version is in the file, and you carry on by opening it.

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
last save before a break, such as yesterday's, stays. 0 keeps all. Other files are never
deleted.

The settings show the backups as a tree, like the Explorer in TiddlyWiki's sidebar: the
folders from the one you chose down to the backups, then the files, with their size. Clicking
a file opens it in a new tab. That tab is a copy to look at: in it the plugin does not save,
and saving downloads the copy as TiddlyWiki does on its own. For a wiki opened from disk, or
served from its folder by a web server, the tab is the backup file itself, and its address
shows where it is. For a wiki from a website, the backup is read from the folder.

## Moving images out of the wiki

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
   go beside the wiki by PUT, under `files`.
2. Save again. The wiki file is now smaller.

A file is named after its tiddler's title, such as `files/photo.png`. A tiddler is emptied only
once its file is written. A file is never replaced: beside another file with its name, the new
one is `photo-2.png`. It is never deleted, even when its tiddler is.

To try it, the
[demo wiki](https://designthinkerer.github.io/TW5-browser-nativesaver/demo.html) has the three
plugins, set up: save it into a folder with "Choose the wiki folder", then open that copy.

- The wiki has to be opened from disk on a computer, served from its folder by a web server,
  or opened in the loader. Elsewhere, such as on Android, nothing is moved.
- The `files` folder has to move with the wiki file.
- Backups do not hold the files. A backup opened from the `backups` folder does not show them.

## Opening wikis in the loader

The loader opens wikis from folders on your computer, each at an address of its own: bookmark
it, or install it as an app. Chrome keeps the access between visits, which it does not do for a
wiki opened from disk. Chrome may clear a site's data when the disk runs low: the loader asks
to keep its own, which Chrome grants from how the site is used, e.g. bookmarked or installed.
Firefox asks you instead, when a wiki is added: allow it. Folders need Chrome or Edge on a
computer: elsewhere, e.g. in Firefox, the wiki is kept in the browser. It is inspired by
[TiddlyStow v2](https://btheado.github.io/tiddlystow/v2), by btheado.

1. Open the loader at https://designthinkerer.github.io/TW5-browser-nativesaver/loader/. Click
   "Select a folder", select the folder of a wiki and allow saving, or drop the folder onto the
   page. The form shows the folder's name, with "Change" to select another. Name the wiki, e.g.
   `notes`, and click "Add". For a new wiki, select "New empty wiki, from tiddlywiki.com" as
   "Wiki file": the loader writes the latest empty TiddlyWiki into the folder, without any
   plugin, as a file named after the wiki, e.g. `notes.html`. It never replaces a file. "New
   empty wiki, prerelease from tiddlywiki.com" writes the next version, still in testing.
2. Open the wiki at its address, e.g. `…/loader/w/notes/notes.html`. Bookmark it, or install it
   as an app, with "Install app" in the plugin's settings or from Chrome's address bar or menu
   on its page: the app has the wiki's own icon, `$:/favicon.ico`. When Chrome asks for access
   again, select "Allow on every visit". The loader's page also shows "Allow access" beside
   each wiki that needs it: you can allow them all from there. When a wiki's file is renamed or
   gone, its row says so, and offers the folder's other HTML files.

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
a file of your computer or as a new empty wiki. Browsers without folders have only this. The
wiki then lives inside the browser: clearing the site's data deletes it, and "Download" is the
way to take it out. Its "Remove" deletes the file. Checked in Chrome only: see `TESTING.md`.

Every wiki opened in the loader can read and change the folders of the others. Install only
plugins you trust. Any page of the loader's site can too: for the loader above, every page of
`designthinkerer.github.io`, this project's and its maintainer's other ones.

### A loader of your own

On a site of its own, no other page can read your folders.

1. Create a GitHub repository for the loader alone and publish it with GitHub Pages, on a site
   of its own: an organization's site or a custom domain, rather than `<user>.github.io`, which
   your other repositories share.
2. Copy the files of `loader-VERSION.zip`, from a
   [release](https://github.com/DesignThinkerer/TW5-browser-nativesaver/releases), into it.
3. Open its page, e.g. `https://<org>.github.io/`, and add your wikis as above.

## Other servers that take PUT

Where the web server that sent the page takes PUT at its address, the plugin saves there as in
the loader: [TiddlyStow v2](https://btheado.github.io/tiddlystow/v2), WebDAV servers, and any
server made for TiddlyWiki's own saver for http(s). The plugin asks with OPTIONS, as that saver
does, and looks for a `DAV` header. A server that gives no `ETag` cannot refuse a save over a
version the page does not know: the settings say "This server does not check saves", and the
plugin reads the start of the file before each save instead. Backups need a server that lists a
folder as the loader does; elsewhere, the settings say that none are kept.

# Roadmap

- Nothing planned. Ideas and bugs go to the
  [issues](https://github.com/DesignThinkerer/TW5-browser-nativesaver/issues).

# Changes

## 0.40.0

- **The plugins are named Native Saver and Native Saver Companion**, up to 0.39.0 "HTML Native
  File System Saver" and "Native Saver Files". Their titles do not change: wikis, settings and
  "Get more plugins" know them as before.
- **The settings of a wiki opened from disk link to the loader**, which keeps the access
  between visits.
- **The loader creates a new empty wiki**, from tiddlywiki.com's latest version or its
  prerelease, named after the wiki, in the folder.
- **The loader keeps wikis in the browser's own storage**, with "Keep it in this browser": from
  a file of your computer or as a new empty wiki. Browsers without folders, e.g. Firefox, have
  only this; "Download" takes the wiki out.
- **Adding a wiki in the loader is easier**: drop its folder onto the page, the form shows the
  folder first with "Change", and the page says why an add or "Allow access" fails. A file
  already in the loader under another name is refused.
- **The loader shows a wiki whose file was renamed or deleted**, and offers the folder's other
  HTML files.
- **The loader asks the browser to keep the site's data** when a wiki is added, so that it is
  not cleared when the disk runs low. Firefox asks you; Chrome decides from how the site is
  used.
- **You can jump ahead in a video beside the wiki, in the loader.** It serves the part of the
  file that Chrome asks for; served whole, the video played from the start only.
- **Fixes in the loader**: a failed save leaves no `.crswap` file, the wiki is read once for
  its favicon and a malformed `_canonical_uri` in `$:/favicon.ico` no longer breaks its
  manifest, "Reload" on the 404 page works at an address with a #permalink, and the page's own
  copy shows when the site answers a server error.

## 0.39.0

- **"Keep backups" makes a backup at most every 10 minutes**, at the first save after that
  time. The saves in between write only the wiki file, and take about as long as without
  backups. "Minutes between backups", in the settings, changes the time; 0 makes a backup at
  each save, as before. "Replace" still keeps the replaced version first.

## 0.38.1

- **Saves with "Keep backups" are faster, notably on Android**: the plugin reads the folder of
  backups at the first save of a visit, then keeps its list. A backup added or deleted by hand
  shows in the settings at the next visit.

## 0.38.0

- **Each wiki in the loader has its own icon as an app**: its `$:/favicon.ico`, else the
  loader's.
- **Wiki names in the loader can have letters of any language**, e.g. `carnet-été`, besides
  digits, "-" and "_".
- **In the loader, a deleted wiki file is created again** at the next save. When its folder
  was moved or deleted, saves stop without an alert, and the dialog says to add it again.

## 0.37.1

- **The loader asks before removing a wiki.** Its folder stays as it is, but its bookmark and
  app stop working.
- **The loader's access page waits for "Allow access"**: it no longer reloads by itself.
- **The loader page opens offline**, as the wikis in it do. A hard reload still needs the
  network.

## 0.37.0

- **The loader opens wikis from folders**, each at an address you can bookmark or install as
  an app, and Chrome keeps the access between visits. It is `loader-0.37.0.zip`, to copy into
  a GitHub Pages repository: see "Opening wikis in the loader".
- **In the loader, the plugin saves to the folder and file the loader gives**, without a
  picker. "Keep backups" and the companion use that folder.

## 0.36.1

- **"Allow on every visit" is suggested over http(s) only.** Chrome offers it to a page opened
  from disk too, but does not keep it: access ends with the tab. There, the status and the
  dialog say that the browser asks again on each visit, even after "Allow on every visit".

## 0.36.0

- **The settings show the wiki file in the folder, with "Change"**, instead of an empty "Wiki
  filename" field. The field shows when the name is not known yet, or is set.

## 0.35.0

- **A "Wiki filename" has to end with `.html` or `.htm`.** Without it, the browser could not
  open the file as a page. Such a name is not used, and its settings say so. A wiki that saved
  to such a file saves to the default name: opened from disk, it asks before creating it.

## 0.34.0

- **The wiki's folder without backups.** "The folder that holds it" saves through the folder,
  with "Keep backups" as an option. Native Saver Files no longer needs backups. Without
  backups, "Replace" downloads the file's version first. Wikis that keep backups do not change.
- **Native Saver Files shows the folder in its settings**: whether files are moved, and
  "Choose the wiki folder", from the saver's new tiddler `ui/folder`.
- **Choosing a folder says that the browser then asks for access** to the whole folder.
- **The plugin descriptions and the readmes credit Claude Fable 5.2 & Opus 5.5**, as README.md
  does.

## 0.33.0

- **Disabling "Remember the wiki file between visits" forgets the file.** On a wiki opened
  from disk, it stayed stored, where any page opened from disk could read it. This visit still
  saves to it.
- **A save after "Replace" that fails no longer leaves the next save unchecked.** "Replace" now
  applies to the save it starts only, and choosing another file or forgetting it cancels it.
- **Each wiki's pickers open where that wiki was saved last**, not where another wiki opened
  from disk was. Once, after the update, they open at the browser's default folder.
- **Choosing a folder asks for access once.** The browser asked again at the first save, which
  could take one more click.
- **"Replace" keeps the file's version with "Backups to keep" at 1.** The same save deleted it.
- **A wiki no longer waits for another wiki's save.** Each wiki file has its own lock: wikis
  opened from disk all waited for each other, and failed after 30 seconds.
- **The revision mark comes first in the page's head**, before other tiddlers placed there,
  so that the check always finds it.
- **"Replace" downloads a large wiki whole.** In one-file mode, the download of the file's
  version was cancelled when the save replaced the file before the browser had read it.
- **"Forget the file" during a save** leaves the status at choosing a file, not "ready".
- **The status follows "Keep backups" at once**, instead of showing the file of the other mode
  until the next save.
- **A failed save deletes no backup.** Old backups are pruned once the wiki file is written.
- **Messages say "your browser", not "Chrome"**, as Edge and other Chromium browsers save too.
- **The settings say when a value is not used**: a "Wiki filename" with `/` or `\`, or "Backups
  to keep" that is not a whole number. Such a filename is ignored, not an error at the save.
- **The readme says what the browser's access covers**: with backups, the whole folder; over
  http(s), every page of the site.

## 0.32.2

- **"Reload" is not offered for a file older than the page with another version**, even in a
  folder with the same name as the page's: the page would hold that version. Where the
  page's address is a path, the dialog names the file "Reload" opens.

## 0.32.1

- **The dialog no longer offers "Reload" for a file in another folder.** With backups, when the
  chosen folder's name differs from the page's folder, a reload would open the page's own file.
  The dialog now says to open the wiki file instead.

## 0.32.0

- **A folder just chosen no longer has its wiki file replaced without the check.** With
  backups, a file there named as this wiki, e.g. another wiki or a newer copy, was replaced
  by the first save. Now the dialog shows when it has changes the page does not have.

## 0.31.1

- **A setting left out of a wiki's own settings tiddler takes the plugin's value**, as the
  settings show it. Such a tiddler replaces the plugin's whole: one without "enable-saver?"
  disabled the plugin, while "Save with this plugin" showed ticked.

## 0.31.0

- **Installing the companion installs what it needs.** In "Get more plugins", Native Saver
  Files is now listed under File Uploads, as File Uploads' own uploaders are, and installing it
  also installs File Uploads and this plugin. The plugin library has File Uploads for that.
- **The demo wiki has File Uploads, set up**, and a note that shows the plugins and how to try
  them: a copy of the demo, opened from its folder, moves images out as it is.
- **The project site names the companion** where it says what the plugin does.

## 0.30.0

- **File Uploads installs from "Get more plugins".** The companion adds Saq Imtiaz's plugin
  library, "SQ Plugin Library", as the tiddler `SQPL` that its site gives: a wiki that already
  has it lists the library once. The demo wiki lists it too.
- **The companion's readme says where File Uploads comes from**, with a link to that library's
  site. So do this README and the project site.

## 0.29.0

- **A companion plugin moves images out of the wiki.** Native Saver Files is optional. With
  the File Uploads plugin, it writes images and other files into a `files` folder beside the
  wiki, and the wiki file gets smaller. See "Moving images out of the wiki".
- **The companion comes with this plugin**: as `nativesaver-files-0.29.0.json` in the release,
  on the project site, and in the plugin library. The demo wiki holds it, where it does
  nothing. The two plugins have one version number.
- This plugin itself is unchanged.

## 0.28.0

- **Another plugin can get the wiki's folder**, to write files beside the wiki, such as images
  taken out of it. See "For other plugins" in the development notes.

## 0.27.0

- **With backups, a wiki opened from disk is no longer saved to a file named after its
  title.** When the page's address gives no name, as on Android, the wiki file is found in the
  chosen folder: the one with the mark of its last save. Without that mark, the plugin asks
  before it saves to the only HTML file there, and asks for "Wiki filename" if there are
  several.
- **A new title no longer moves the saves to another file.** Only "Wiki filename" does. A wiki
  from a website is named after its title once, when the folder is chosen.

## 0.26.0

- **A page that is not from a web server counts as opened from disk**, such as a file opened
  in Chrome on Android (`content://`). Saving then asks before it creates a new file in the
  chosen folder, and remembers the file only with "Remember the wiki file between visits".
- **The dialog no longer names a file or a folder it cannot know.** When the page's address
  gives neither, it says "the file you opened" and "the folder that holds the wiki file".

## 0.25.3

- **A wiki opened from a file on Android is saved to that file.** Its address ends with the
  file's whole path, which was taken for its name: with backups, saving failed with "Name is
  not allowed".

## 0.25.2

- **The words follow TiddlyWiki's own**: "disabled" for "turned off", "Wiki filename",
  "Remembered File", questions that begin "Do you wish to", and no full stop after a note of
  one sentence. Three messages no longer begin with "Not saved:" where the dialog or the
  status already says so.
- **"TiddlyWiki" is no longer a link** in the dialog, the settings and the readme, where
  CamelCase words link (the default before TiddlyWiki 5.3).
- **The settings have the dialog's "Keep backups" box**, in place of the two "Save as"
  choices.

## 0.25.1

- **The dialog says the same in fewer words**, about a third less, written as TiddlyWiki's own
  interface is. "Keep a backup of each save" is now "Keep backups".

## 0.25.0

- **The dialog offers backups.** "Keep a backup of each save" in the dialog that asks for the
  wiki file turns on "One file, with backups": the dialog then asks for the folder instead.

## 0.24.0

- **The dialog offers to remember the file.** For a wiki opened from disk, "Choose the wiki
  file" now comes with "Remember the wiki file between visits" and its risk. Before, the
  option was only in the settings, and nothing said why each visit asked for the file again.

## 0.23.1

- **The demo is the plugin library.** The project site has one wiki instead of two, so the
  library's address changed. Wikis on 0.23.0 need this version installed by hand once.

## 0.23.0

- **Updates from inside TiddlyWiki.** The plugin adds a plugin library, hosted on the project
  site: Control Panel, Plugins, "Get more plugins" lists new versions and installs them. Only
  the plugin is fetched from the library, about 110 kB. Wikis on 0.22.0 or earlier need this
  version installed by hand once.

## 0.22.0

- **"Replace" keeps the file's version**, so the choice can be undone. With backups, it becomes
  a backup dated when the file was changed. With one file, it is downloaded on the click, as
  `wiki.replaced-<time>.html`. If it cannot be kept, nothing is replaced.

## 0.21.0

- **Two tabs that save at the same moment no longer replace each other's changes.** Each tab
  found the file as it expected, and the second write won without asking. The check and the
  write now run in one tab at a time: the second tab finds the first one's changes and asks.
  A save that waits 30 seconds for another tab fails with "another tab is still saving this
  wiki", and can be tried again.

## 0.20.1

Saving works as before.

- The saver's source is split into 11 files, one per concern, which the plugin ships as the
  saver and 10 library modules. It now adds 102 kB instead of 90 kB to every saved wiki and
  every backup.

## 0.20.0

Saving works as before. The plugin is smaller and leaves more to TiddlyWiki's own code.

- **Needs TiddlyWiki 5.2.2 or later**, instead of 5.2.1. TiddlyWiki 5.2.1 left the plugin's
  version mark out of saved files, so the plugin added it by hand; from 5.2.2, TiddlyWiki
  writes it. The demo now runs on 5.2.2.
- **A quarter smaller.** The plugin's JavaScript ships without its comments, so the plugin
  adds 90 kB instead of 120 kB to every saved wiki and every backup. The commented source is
  on GitHub.
- **The `<$nativesavercontroller>` widget is gone.** The buttons' messages (`ns-choose-file`,
  `ns-allow-access`, `ns-overwrite` and `ns-forget-file`) are heard at TiddlyWiki's root
  widget, like `tm-save-wiki`, so a button that sends one works anywhere, without a wrapper.
  If you changed the plugin's settings or dialog tiddlers, delete your copies. The message
  `ns-reset-file-saver` is now `ns-forget-file`.
- **Backups made by 0.9 to 0.12 are no longer renamed.** Those versions named backups after
  the time only. Such files are left where they are, neither listed nor deleted.

## 0.19.1

- **A file edited outside TiddlyWiki is not replaced without asking.** A text editor or a
  script changes the file but keeps its version mark, and the plugin took the same mark to
  mean that a sync tool had rewritten the file. After this tab has saved, a file of another
  size now counts as changed elsewhere, whatever its mark. A sync tool that rewrites the file
  keeps its size, so it still raises no warning.

## 0.19.0

- **A page from a website says where your saved version is.** After saving a wiki opened from
  a website, such as the demo, a refresh shows the website's version again, which could look
  as if the save had not worked. The dialog and the settings now say "This page is the
  website's version", that your saved version is in the file on your disk, and to open that
  file to carry on. Before, they said the file "was changed elsewhere".
- **"Reload" is also offered when a web server serves the page from the wiki file**, such as
  `python3 -m http.server` run in its folder, as it is for a wiki opened from disk. To tell
  such a server from a website with a copy of its own, the plugin asks the server for this
  page's headers, once for each state of the file, and waits 3 seconds at most.

## 0.18.0

- **A backup opens as the file it is, where it has an address.** For a wiki opened from disk,
  or served from its folder by a web server (such as `python3 -m http.server` run there), the
  link is the backup's place next to the wiki, such as
  `backups/notes/notes.2026-11-29T10-15-00-000Z.html`. The new tab's address shows where the
  file is, the tab can be reloaded or bookmarked, and the link can be copied.
- A wiki from a website has no such address, so there a backup is still read from the folder,
  as it is when the chosen folder does not hold the file the page was opened from. To tell a
  server that serves the folder from a website with a copy of its own, the plugin asks the
  server for this page's headers, twice at most: only the first answers with the size and time
  of the wiki file in the folder.
- **A backup opened from its file is a copy to look at**, like one opened from the list. In
  `backups/<wiki name>/`, the plugin stands down, so a backup stays as it was saved. Before,
  the plugin offered to save into the backup file.

## 0.17.0

- **The backups are shown as a tree, like the Explorer in TiddlyWiki's sidebar.** Instead of a
  list of dates, the settings show the folders from the one you chose down to the backups,
  such as `notes/`, `backups/`, `wiki/`, each with the number of backups in it, then the
  backup files under their own names, with their size. Folders open and close with a click,
  and start open. The files are in name order, the oldest first, as in a file manager. A file
  still opens in a new tab, and its tooltip gives the local time of the save.
- The tree is TiddlyWiki's own `tree` macro, so it looks and works like the Explorer, with the
  wiki's palette colours.

## 0.16.0

- **The settings list the backups.** With "One file, with backups", the settings show the
  wiki's backups, newest first, with the time and size of each and the folder they are in,
  such as `notes/backups/wiki`. The list is read from the folder when the wiki opens, once
  Chrome allows access, and at each save. It shows the 100 newest at most, and says how many
  older ones there are.
- **A backup opens in a new tab.** Clicking one opens it as it was saved, read straight from
  the folder. That tab is a copy to look at: in it the plugin stands down and says so, and
  saving downloads the copy as TiddlyWiki does on its own. Backups made by earlier versions
  carry their own copy of the plugin, which offers to choose a file instead.

A web page cannot open the file manager or learn a folder's full path, so the list gives the
path from the folder you chose.

## 0.15.1

- **Simpler bookkeeping inside the saver, with no change in normal use.** What the page knows
  of the wiki file (whether it has written it, and what it looked like afterwards) is now kept
  with the file's location, so forgetting or changing the file cannot leave any of it behind.
  The two flags that made a save ask for a file are now one.
- After "Forget the file", cancelling the file picker no longer goes back to the forgotten
  file in the rare case where forgetting it had failed. The next save asks again.

## 0.15.0

- **Big or password-protected wikis can choose their file.** Chrome only opens a file picker
  or its permission prompt within a few seconds of a click. "Choose the wiki file" and "Allow
  saving" asked during the save, after TiddlyWiki had rendered the wiki. When rendering took
  over 5 seconds that was too late, and the dialog came back every time. They now ask at once,
  then save.
- **The dialog works from the keyboard.** The focus starts on its main button (for a file
  changed elsewhere, on the choice that loses nothing), Tab stays inside, Esc closes it, and
  the focus goes back to where it was. Screen readers announce it as a dialog, by its title.
- **Refusing Chrome's permission prompt no longer opens the file picker.** The status says
  that Chrome did not allow saving, and the dialog offers "Allow saving" or "Choose a
  different file".
- **Cancelling "Choose a different file" changes nothing.** No save is attempted, and the
  status stays as it was.
- **File names are shown as they are.** In the "Replace" button, a name such as
  `MyNotes.html` or `__draft__.html` was parsed as wikitext.
- **A default file name is always valid.** With backups and no file name in the page's
  address, the file is named after the wiki's title. A title with `/` or `:` failed with "Name
  is not allowed"; such characters are now replaced by `_`. The settings called this "the
  download name" and now say where the name comes from.
- The readme, the site and the release notes say what is tested (Chrome on a computer) and
  what should work but is untested (Edge, Chrome on Android). `TESTING.md` lists what to check
  by hand before a release.
- The plugin description and the readme now credit Claude Fable 5.2.

Upgrading: nothing to do.

## 0.14.0

- **Backups keep the last save before a break.** The kept backups were the oldest in each
  period, so after today's first save, only the first of yesterday's saves was left. Now the
  backup whose neighbours are closest together for their age goes first: recent saves stay
  close together, older ones further apart, and the last save before a break stays. A small
  number to keep is spread over time too; 5 used to keep only the last minutes and the first
  backup.
- **Saves after edits no longer ask.** The saves TiddlyWiki makes after each edit no longer
  open the file picker, Chrome's permission prompt or a question, and show the dialog once per
  situation, so "Not now" holds. The save button still asks.
- **No question after choosing a file with another name.** The picker has already emptied the
  chosen file, so answering no left it empty. Chrome asks before replacing a file.
- **Fewer false "changed elsewhere" warnings.** A file with the page's version mark is not
  treated as changed, even if a sync tool rewrote it. Cancelling "Choose a different file"
  keeps saving to the current file, instead of warning at the next save.
- **"Forget the file" forgets only this wiki's file.** It forgot the file of every wiki on the
  same site, or of every wiki opened from disk.
- **A file that was moved or deleted is forgotten**, so the next visit doesn't say so again.

Upgrading: nothing to do. Backups kept by the previous rule stay, and are thinned by the new
one as new backups are made.

## 0.13.4

- **A new wiki file no longer stops the save as "changed elsewhere".** When a remembered
  folder did not have the wiki file and you agreed to create it, the plugin created it empty,
  then compared it with the page and stopped, leaving the file empty. An empty file has nothing
  to lose, so it is never treated as changed elsewhere, on opening or when saving.

## 0.13.3

- **Shorter text throughout.** The plugin description fits on one line, and the readme,
  settings, dialog and messages say the same in fewer words. Errors from the browser are shown
  as they are, without "Encountered error while saving to file system".
- "One file, plus a backup of each version" is now "One file, with backups", and "Ask before
  replacing a wiki file that was changed elsewhere" is "Ask before replacing a file changed
  elsewhere".

## 0.13.2

- The plugin description and the readme say that this fork was developed with Claude Opus 5.5,
  and the readme credits the original plugin's author.

## 0.13.1

- **A new "Wiki file name" applies from the next save.** In versioned-backup mode, the plugin
  kept saving to the previous file until the wiki was reloaded. Now the next save goes to the
  new name, and its backups to the matching folder. If a file with that name is already in the
  folder, and this page has not saved to it, the plugin asks before replacing it; saying no
  leaves both files as they are and shows the reason in the settings.

## 0.13.0

- **Backup names start with the wiki's name**, such as
  `notes.2026-11-29T10-15-00-000Z.html`, so a backup moved out of its folder still says which
  wiki it belongs to.
- Upgrading: on the first save, backups named after the time only are renamed, and moved from
  `backups/notes.html/` when they are still there. Backups of other wikis are left alone.

## 0.12.0

- **Kept backups are spread over time.** Every save makes a backup, autosaves included, so
  keeping the 20 most recent covered only the last few minutes of editing. Now the newest is
  kept, then the oldest one in each period going back, each period twice as long as the one
  before. The oldest backup always stays, and 20 reach back about three months.
- **Backups go into `backups/notes/` for `notes.html`**, instead of a folder named like a
  file, `backups/notes.html/`. The extension stays in the folder name only when another wiki
  in the same folder has the same name, such as `notes.htm`.
- Upgrading: on the first save, the dated backups in `backups/notes.html/` move into
  `backups/notes/`, and the old folder is removed if nothing else is in it. The kept backups
  are then spread over time, so most of those made minutes apart are removed.

## 0.11.4

- **A file that was moved, renamed or deleted no longer ends in an error alert.** The plugin
  says it is no longer where it was, when the wiki opens or at the next save, and the dialog
  asks for a file again, without trying the missing one again. The same goes for the folder
  in versioned-backup mode.

## 0.11.3

- **Versioned backups save into the file the wiki was opened from.** With "One file, plus a
  backup of each version", the wiki was saved in the chosen folder under the name TiddlyWiki
  gives downloads (the wiki's title), not the page's own file, although the dialog said
  otherwise. Reloading then showed none of the changes. The "Wiki file name" setting still
  decides when set.
- **Choosing the right folder is easier.** The folder picker opens in the folder of the file
  used so far, and for a wiki opened from disk the dialog and settings name the folder that
  holds it. The `backups` folder is created inside it; you don't choose it.
- **A folder without the wiki file is questioned.** For a wiki opened from disk, or a
  remembered folder that no longer has the file, the plugin asks before creating a new one.
- Upgrading: if you used versioned backups with a wiki whose file name differs from its title,
  the next save asks before creating the page's file in the folder. To keep saving to the old
  file, set "Wiki file name" to its name.

## 0.11.2

- **The conflict dialog helps you open the file** whose changes you want to keep: a "Reload"
  button when the page was opened from that file on disk, and otherwise how to open it (in
  Chrome, Ctrl+O, or ⌘O on a Mac). A direct link is not possible: Chrome only tells the plugin
  the file's name, not its folder, and pages from a website cannot open `file://` links.

## 0.11.1

- **Wikis on TiddlyWiki 5.2.1, such as the demo, are protected too.** TiddlyWiki 5.2.1 leaves
  raw markup tiddlers out of saves, so the revision mark was never written there and only the
  time-based check ran: a copy saved from the demo could still be overwritten when the demo was
  opened again. On 5.2.1 the saver now adds the mark itself; later versions are unchanged.
- **The warning appears when the wiki opens**, when Chrome already allows saving to the file,
  instead of only at the first save. Until then the status said it was saving to the file.

## 0.11.0

- **A page older than the file no longer overwrites it.** Every save includes a revision mark,
  the time of the save, at the top of the file's `<head>`. Before the first save to a
  remembered file, the plugin compares the file's mark with the page's own and, if they differ,
  shows the "changed elsewhere" dialog. This protects a copy saved from the demo on the project
  site, or from a wiki published on a website, when that page is opened again. TiddlyWiki
  writes the mark from a plugin tiddler tagged `$:/tags/RawMarkupWikified/TopHead`, like its
  own `<meta>` tags, so other savers include it too; the saver itself writes the text unchanged
  and reads only the start of the file.
- **The conflict dialog says to open that file** to keep its changes, instead of reloading,
  which brings back the same page when it comes from a website.
- **A dialog no longer goes missing** when a save fails while the previous one is still
  closing.

## 0.10.1

- **A settings tab on the plugin page**, next to readme and license, with the same status and
  settings as in Control Panel, Saving.

## 0.10.0

- **No more browser alert boxes when a save needs you.** Choosing the file, allowing saving
  again and a file changed elsewhere open the plugin's own dialog, with the button that
  resolves it, and the wiki stays unsaved meanwhile. Cancelling the file picker is silent.
- **A file changed elsewhere can be resolved from the dialog**: "Save to a different file"
  keeps both versions, "Replace" saves over it once. Before, the only way out was reloading or
  turning the check off.
- **A remembered file that needs permission asks for permission** ("Allow saving") instead of
  opening the file picker again.
- **Redesigned settings**: a status panel with one line saying what is happening and the button
  that fixes it; options grouped under Saving, Remembering the file and Help; radio buttons for
  the save mode; the `file://` option only when the wiki was opened from disk; "Choose a
  different file" and "Forget the file" (which replaces "Reset file save location").
- **Follows the wiki's theme**: colours come from the palette, with TiddlyWiki's own buttons
  and icons. Notes are readable (6.8:1 in Vanilla instead of 1.9:1), the main button picks
  black or white text for its colour, and forced colours mode is supported.
- **Turning the plugin off and on takes effect at once**, without saving and reloading.
- The welcome dialog is replaced by the short action dialog.
- Tests: rendering of every state in a real TiddlyWiki, and Chrome tests for the startup
  dialog, a conflict resolved with "Replace", and choosing a different file.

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

Run `npm run build`. It compiles the TypeScript in `src/` and `companion/`, without its
comments, and writes the two plugins to `dist/`:
`$__plugins_slaymaker1907_browser-nativesaver.json` and
`$__plugins_theophile.dev_nativesaver-files.json`, which you can drag into a wiki.

Each file in `src/` is one TiddlyWiki module: `saver.ts` is the saver, and the others are the
libraries it requires. The header of each says what it holds.

`companion/` is the companion plugin, Native Saver Companion: `uploader.ts` writes the files
for the File Uploads plugin, through the storage `wikiStorage()` gives, and `startup.ts` starts
its uploads when the files beside the wiki can be written. Two `config-*.tid` set File Uploads
up, as shadows: its uploader, and its automatic uploads off. `library.tid` adds the plugin
library that has File Uploads. Its version is this plugin's, from `src/plugin.info`.

## Testing

Run `npm test`. It compiles the TypeScript and runs the `node:test` suites in `test/`:

- `saver.test.mjs`, `location.test.mjs`, `conflict.test.mjs`, `backups.test.mjs`,
  `put.test.mjs` and `storage.test.mjs` run the saver against `test/harness.mjs`, a fake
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
  saved with backups and then served from its folder, an image is moved beside the wiki.
- `plugin.test.mjs` checks the tiddlers and the modules of the two plugins, and
  `package.json`.
- `companion.test.mjs` loads the companion into TiddlyWiki, current and oldest
  (`companion-oldest.test.mjs`), with File Uploads for its settings. They call the uploader as
  File Uploads does, on the saver's storage over the fake folders and the fake server of
  `test/harness.mjs`, and read the messages the companion sends to it.
- `release.test.mjs` checks the release notes made from this README and the Release workflow.
- `loader.test.mjs` runs the loader (`loader/`) in Chrome, served as GitHub Pages serves it:
  adding a wiki, its address and the files beside it, saving a wiki without the plugin and
  one with it, the handoff to the plugin, and a hard reload. Its picker gives a folder of the
  browser's private storage; one test drops a folder of the real disk instead.
- `docs.test.mjs` checks the project site as it is deployed: the plugin download matches the
  sources, the page's metadata and links are complete, and in Chrome the page loads without
  errors, fits a 320 px screen, and its save example, download and demo link work. Served as
  GitHub Pages serves it, the loader at `loader/` opens a wiki, which comes back after a hard
  reload, and its service worker stays out of the rest of the site.
- `library.test.mjs` checks the demo wiki, which is the plugin library: it is on the oldest
  TiddlyWiki, the bytes its index names are the two plugins and File Uploads, and in Chrome a
  wiki finds a later version of each plugin in it and installs it. The demo has File Uploads,
  which the companion sets up, and opened from the website it moves nothing. In a wiki without
  the plugins, installing the companion from the library installs the three.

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
  - Everything else is read-only: `PUT` and `DELETE` elsewhere are 405, with `Allow`. A name is
    never `.`, `..` or two parts.

  While Chrome asks again for access, the wiki's address shows "Allow access" instead. The
  manifest's icon is the wiki's favicon, which `w/notes/favicon.ico` serves: the file
  `favicon.ico` beside the wiki, else its `$:/favicon.ico`, read from the tiddler store of
  TiddlyWiki 5.2.0 and later. Without either, it is `icon.svg`. It also keeps a copy of
  `index.html` and `icon.svg`, used when the network fails: the loader page opens offline, but a
  hard reload, which bypasses the service worker, still needs the network.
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
folder with `Accept: application/json`, a delete `DELETE`. Where the server does not list its
files, no backups are kept, and the settings say so.

The tests cannot grant writing to a real folder, nor restart Chrome: see "What Chrome keeps"
and [TESTING.md](TESTING.md).

## The project site

`docs/` is the project site: `index.html` is the landing page, `browser-nativesaver.json` the
plugin file it offers for download, and `nativesaver-files.json` the companion's.
`settings.webp` is its screenshot of the settings: when they change their look or their words,
`npm run screenshot` retakes it in Chrome.

The Pages workflow publishes it on every push to `main`, with the loader in `loader/`, its
`404.html` at the root, and `demo.html`: a demo wiki with the two plugins, on the oldest
TiddlyWiki they support. `npm run build-site` writes the same site to `dist/site`. The demo is
built from `demo/`, and is also the plugin library: it is rendered with the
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

After changing a plugin, run `npm run update-docs`. It rewrites the two plugin files in
`docs/`. A test fails if one is out of date.

## Releasing

Set the version in `src/plugin.info`, `package.json` and `docs/index.html` (tests check
that they match), describe the changes under a `## VERSION` heading in the Changes section of
this README, and run `npm run update-docs`. Merging that into `main` deploys the site, so wikis
are offered the new version by the plugin library from then on. The merge also publishes the
release: when the version on `main` has no release yet, the Release workflow runs the tests
and publishes a GitHub release named after the version and tagged, for example, `v0.10.0`,
with the plugin file attached as `browser-nativesaver-VERSION.json` and the companion as
`nativesaver-files-VERSION.json`, and the loader as `loader-VERSION.zip`. Pushing that tag by
hand does the same. The notes are made
from the README section;
`node scripts/plugin-files.mjs release-notes VERSION` shows them.

## For other plugins

A plugin that writes files beside the wiki, such as images taken out of it, gets them from
this one:

```js
const { wikiFolder, wikiStorage } =
    require("$:/plugins/slaymaker1907/browser-nativesaver/folder.js");
const storage = await wikiStorage(); // the files beside the wiki, or null
await storage.write("files/photo.png", blob); // a string or a Blob; never replaces a file
const entries = await storage.list("files"); // [{ kind, name, size, lastModified }], folders first
const file = await storage.read("files/photo.png"); // a File
await storage.delete("files/photo.png");
const folder = await wikiFolder(); // a FileSystemDirectoryHandle, or null
```

`wikiStorage()` gives the files only when a file written there can be opened from the wiki by
a relative address. On a web server that takes PUT, such as the loader, the server holds the
folder: the storage writes by HTTP, and `wikiFolder()` is `null`. Elsewhere, the storage is the
folder's handle, which `wikiFolder()` gives: this plugin saves to the folder that holds the
wiki, with or without backups, Chrome already allows writing to the folder, and the page's
address reaches it (`file://`, or a web server that serves the folder). A path is a list of
names with `/` between them, from the wiki's folder; a failure is a `NotFoundError`, an
`ExistsError`, a `NotSupportedError` (the server does not list its files) or a `TypeError` (not
a path of names). Neither ever opens a picker or a permission prompt: on `null`, call again
later, e.g. when the tiddler `$:/temp/plugins/slaymaker1907/browser-nativesaver/status`
changes. This plugin writes only the wiki file and its `backups` folder there.

To let the user choose that folder, transclude
`{{$:/plugins/slaymaker1907/browser-nativesaver/ui/folder}}`. It shows the folder's status.
When the plugin saves to the file only, it shows "Choose the wiki folder" instead, which
switches to the folder and opens the picker. That title does not change.
