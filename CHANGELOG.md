# Changes

What each version of Native Saver and its companion changed, newest first. The release
notes of a version are made from its section: see "Releasing" in the README.

## 0.55.0

Fixes from a review of the three plugins and of the loader.

- **Apache that compresses pages**, as Debian and Ubuntu set it up: every save stopped as a
  conflict.
- **Another device that saves at the same moment**: on a server whose answer to a save has no
  ETag, e.g. Apache or nginx, its version could be replaced without a question.
- **"Replace", when the file changes once more** before it is written, e.g. by another device: that
  version was lost. Nothing is replaced now, and the dialog shows again.
- **A file changed elsewhere while a backup is written**, or right after a save: the version of the
  other device could be replaced without a question. So could the first one that came after "Ask
  before replacing a file changed elsewhere" was enabled again.
- **A server that answers a save with its login page**, once the session ended: the save counted in
  some cases, e.g. with "Replace", or where pages are compressed.
- **Apache, two saves within a second**: the second stopped as a conflict that was not one. So did
  every save of a file dated ahead of the server's clock.
- **Backups and moved files, by PUT**: they count as written or deleted only with 200, 201 or
  204, as the wiki does since 0.54.2 (#344).
- **An edit made while a save is written** counted as saved, and the tab closed without a
  question. It counts as a change now.
- **Open tabs, after a conflict**: "Combine and save" in one tab showed the others a conflict
  that was not one, and could replace an edit made there meanwhile. After a conflict in two
  tabs, each save of one could be a conflict in the other from then on.
- **Open tabs, with a draft**: "Combine and save" could undo what another device changed, or
  delete the draft, when another tab had saved while the draft was open.
- **Open tabs, the shadow tiddlers of plugins**, e.g. the size of the window: they were sent to
  the other tabs, which then saved them in the wiki.
- **Open tabs, with code that is not saved** in one, e.g. a new plugin: a tab opened or reloaded
  then did not get its edits, and could replace them. The edits go both ways now.
- **Open tabs, other fixes**: a tab whose closing was cancelled no longer followed the others,
  and a switch to another tab during a save could show a conflict that was not one.
- **"Save to", changed and set back** with no other file chosen, keeps the wiki's file.
- **An earlier "Wiki filename"**: going back to it replaced that file, also when it was changed
  elsewhere meanwhile. The plugin asks first now, as for any other file there.
- **"Remember the wiki file between visits"**, enabled once the file is chosen, remembers it.
- **A conflict with many changed tiddlers**: the settings took 7 seconds to show 2000 of them.
- **Companion, a wiki with a password**: the files moved out are not encrypted, and nothing said
  so. An alert says it once, and the settings do too. The settings of Native Saver Tiddlers say it
  of the files written before the wiki had a password.
- **Companion, square brackets in a title**, e.g. `photo [1].png`: such an image kept all the
  files sent with it in the wiki.
- **Companion, "Put the files back"** damaged a video or an audio file of a type that TiddlyWiki
  does not list, e.g. `video/quicktime`.
- **Companion, two tabs in sync**: both moved a new image, which gave a false alert or a second
  file. The tab where it was added moves it.
- **Tiddlers, a backup put back** in place of the wiki file: the newer tiddler files undid it as
  the wiki opened, without a word. The plugin asks now: keep the backup's tiddlers, and the files
  go back to them, with what they had kept in one file in `backups`, or load the newer ones.
  Backups made from this version on ask, since a backup runs the plugin it holds.
- **Tiddlers, drafts**: in a folder without the wiki's own files, a draft replaced the wiki's of
  the same title without a word. The wiki's is kept in a file in `backups` now. A tiddler saved
  from its draft after the last save of the wiki file showed its older text at the next opening
  from disk.
- **A backup put back while a tab is still open** on the wiki: that tab could save over it
  without a question. That is a conflict now.
- **Tiddlers, a wiki file edited without them**, e.g. in Firefox or on Android: a tab still open
  replaced it, and the edits were lost. That is a conflict now.
- **Tiddlers, code and settings**: they are in the wiki file only. The tab now asks before it
  closes when one is not saved, also in a wiki that keeps no tiddler files, e.g. one with a
  password. A background save that failed no longer stops the later ones.
- **Tiddlers, another folder** chosen in an open wiki: the tiddlers that had a file were not
  written there, and left the wiki at the next opening. The same folder back, e.g. after Chrome
  asked for access again, no longer asks what to do with it.
- **Tiddlers, a file that cannot be read**, e.g. emptied by a sync tool: its tiddler was deleted
  from the wiki. It stays now, and the file is left as it is.
- **Tiddlers, drafts**: with two tabs, a draft could be deleted at the next opening, or come
  back without its last words. A tiddler changed elsewhere while its draft was open made the
  next opening ask what to do with the folder.
- **Tiddlers, two tabs**: a tab opened just after an edit in another one put the older text back
  there.
- **Tiddlers, conflicts**: an edit made while the plugin wrote a conflict copy was lost, and a
  save tried again after a failure could replace the version of another tab.
- **Tiddlers, "Load"** replaced code of the wiki, e.g. a startup action, with a file of the same
  title. It leaves the code as it is.
- **Tiddlers, filenames that differ by case only**, on Linux: one of the two files was deleted.
- **Tiddlers, typing in a new system tiddler** was slow in a wiki with many plugins.
- **Loader**: a save that creates the wiki file and fails, e.g. on a full disk, no longer leaves
  an empty file.
- **Loader, "Download"** of a wiki kept in the browser: the page says when the wiki has files
  beside it, which only the ZIP has, and when the wiki file does not have the last changes, with
  Native Saver Tiddlers.

## 0.54.5

- **"Choose the wiki folder", cancelled**: the button in the settings of Native Saver Companion
  and of Native Saver Tiddlers set "Save to" to the folder before the picker opened. With the
  picker cancelled, the wiki stopped saving, with "Not saved: no folder chosen yet". "Save to"
  now changes once the folder is chosen: a cancelled picker leaves the wiki saving to its file.

## 0.54.4

- **Two tabs, a conflict that was not one**: a tab that was reloaded, or opened after another
  tab was closed, showed `"notes.html" has changes that this page does not have` once another
  tab saved, and its saves stopped, though it had every change. So did a tab after two saves
  of another tab that overlapped. These tabs take the saves now.

## 0.54.3

- **Loader, when Chrome asks again for access to a folder**: a refused save no longer says to
  reload the wiki, which lost the changes not saved yet. It says to open the loader in another
  tab and click "Allow access" there. The loader page looks again each time it is shown. The
  service worker keeps each wiki's folder while it runs, which keeps Chrome from dropping the
  access between two saves. On Android, Chrome may ask after a switch to another app: keeping
  the loader open in another tab should avoid it. Not tried on a phone.

## 0.54.2

- **Saving by PUT, an answer that is not a save**: a save counted with any answer from 200 to
  299. It now counts only with 200, 201 or 204 at the wiki's own address. A save that the
  server only accepts (202), or sends to another address, e.g. to a login page once the session
  ended, fails and says so. Where the answer has no ETag, the plugin asks for the file: one
  with the ETag it had, or none, and not the size of what was sent, is not saved either. On a
  server without ETags, that is one more request for each save.

## 0.54.0

- **Companion, a file that cannot be moved**: it no longer holds back the files after it, which
  stayed in the wiki. It is not tried again at each save, with an alert each time: one alert
  says so, and the settings list the file with the reason. It is tried again when its tiddler
  changes, when the wiki's folder or the files' folder does, when files can be moved again,
  or with the new "Try again".

## 0.53.1

- **A draft that no file had**: with "Keep open tabs in sync", a draft stays in its tab, and so
  do the saver's settings. A save from another tab marked the tab as saved all the same: it
  closed without a question, with a draft that was in no file. The tab now stays unsaved, and
  is unsaved again when another tab saves over the file that had its draft.

## 0.53.0

- **A password changed in another tab**: with "Keep open tabs in sync", a tab that saves with
  another password, or without one, tells the other tabs. They show "The password was changed
  in another tab" with "Reload", and do not take that save: their own saves stop as a conflict
  until they are reloaded. Before, such a tab went on saving with the password it had, or
  with none, and put the old state back without a question.
- A tab whose own password change is not saved yet is not told to reload.

## 0.52.2

- **A wiki with a password, open in two tabs over http(s)**: "Keep open tabs in sync" sent
  the other tabs whether a tab has the password, which TiddlyWiki keeps in `$:/isEncrypted`.
  After a password was set or cleared in one tab, a save from the other could write a file
  with no tiddlers. Each tab now keeps its own.
- **"Combine and save" in a wiki with a password** deleted `$:/isEncrypted` from the page, and
  the save that followed could write the wiki unencrypted. It is no longer among the changes.

## 0.52.1

Fixes for backups on a WebDAV server, new in 0.52.0.

- **A backup opened from the settings stays as it was saved.** On a WebDAV server, an edit in
  that tab saved the copy over the backup, through TiddlyWiki's own saver for http(s). Now an
  edit there saves nothing, and the save button downloads the copy.
- A listing that the server refuses once, e.g. with 503, fails that save. Before, the settings
  then said that no backups are kept, and none were until the next visit.
- With "Keep backups" on a server that finds nothing at the address of the wiki's folder, a
  save no longer fails: the settings say that no backups are kept.

## 0.52.0

- **Backups on a WebDAV server**: the plugin lists a folder there with `PROPFIND`, where it
  only asked as the loader answers. "Keep backups" writes a backup at a save, the settings list
  the backups, old ones are deleted, and "Replace" keeps the file's version first. Before, the
  settings said that no backups are kept, and on Apache a save with "Keep backups" failed.
- The companion lists the unused files there too.
- The folders a file goes into are also created where the server answers 404 or 500 for a
  folder it lacks, as rclone and nginx do, and not only 409.
- Tried in Chrome with Apache, nginx, rclone and WsgiDAV. On Apache, a save within a second
  of the last one still stops as a conflict: its `ETag` is weak for that second.
- **Native Saver Tiddlers stays off on a WebDAV server**, as its limits say: its settings say
  that the wiki is saved as one file. Before, it wrote the tiddlers' files there the first
  time, on a server whose folders it could not list.
- For other plugins: `list()` of `wikiStorage()` works on a WebDAV server.

## 0.51.0

- **Native Saver Tiddlers writes text of any type as a `.tid` file**: a stylesheet, a Markdown
  note, a data tiddler. Git shows its changes line by line, and any editor reads it. Before,
  only wikitext was a `.tid` file: the text of the others was one line of a `.json` file.
- An image kept in the wiki stays a `.json` file, with any tiddler that has fields a `.tid`
  cannot hold.
- A `.json` file that an earlier version wrote for such a tiddler stays, and is read as before.
  It becomes a `.tid` file the next time its tiddler is edited.
- Native Saver and its companion are unchanged.

## 0.50.2

- **Native Saver Tiddlers is not compatible with TiddlyWiki on Node.js**, and stops where it
  meets its files: a `tiddlers` folder with a `.meta` file, a subfolder or `tiddlywiki.files`.
  It reads and writes nothing there, the wiki stays one file, and the plugin's settings name
  one of them.
- Before, a wiki lost from its page each image, stylesheet or JSON tiddler that TiddlyWiki on
  Node.js had saved in its folder: Node.js keeps them its own way, e.g. as `photo.png` and
  `photo.png.meta` in place of `photo.png.json`. A wiki file put beside such a folder wrote a
  second file for each of them.
- The README and the plugin's readme no longer present `tiddlers` as a folder for TiddlyWiki
  on Node.js. Compatibility with other tools that save each tiddler to a file is on the
  Roadmap, for later.
- Native Saver and its companion are unchanged.

## 0.50.1

- **Native Saver Tiddlers does nothing in a wiki that TiddlyWiki on Node.js serves**, or that
  syncs its tiddlers with another server, and its settings say so. Before, with its setting
  selected, it took the place of the server's sync on TiddlyWiki 5.4.
- Native Saver and its companion are unchanged.

## 0.50.0

- **Native Saver Tiddlers is in "Get more plugins"**, under "Native Saver", and in the demo.
  The project site has a section on it.
- **It does nothing until you select it.** After installing it, save and reload, select "Save
  each tiddler to a file of its own" in its settings, then save and reload again. Before, it
  started as soon as it was installed.
- A wiki that already saves its tiddlers to files goes on: its setting is selected.
- Native Saver and its companion are unchanged.

## 0.49.2

- **Native Saver Tiddlers: a tab that opens beside another one keeps the version of a tiddler
  file changed elsewhere**, e.g. by Git. Before, the tab already open sent it its own older
  version of that tiddler, which took the place of the file's version in the new tab's page.
  The file itself was not replaced. Now the tabs already open send a tab that opens only what
  the files did not have before it opened. Both plugins need this version for it.
- For other plugins: `registerTiddlerFiles()` takes an optional `writtenBefore(title, tiddler, time)`.
- The companion is unchanged.

## 0.49.1

- **Native Saver Tiddlers: an edit no longer replaces a tiddler file that another tab of the
  wiki changed, when the page does not have that tab's edit**, e.g. with "Keep open tabs in
  sync" disabled. The edit is kept as a conflict copy, with an alert, as for a file changed by
  another program. Before, the second tab saved over the first one's file with no alert.
- Native Saver and its companion are unchanged.

## 0.49.0

- **A new optional plugin, Native Saver Tiddlers, saves each tiddler to a file of its own**:
  tiddlers in `tiddlers` beside the wiki, and drafts in `drafts`. A save writes only the
  tiddlers that changed, Git and sync tools see which ones, and the wiki file stays a complete
  wiki, saved every 10 minutes and each time the tab is hidden. It is experimental: keep
  backups. It is attached to the release and on the project site, and is not in "Get more
  plugins" yet. See "Saving each tiddler to a file" in the README.
- **It starts once installed**: the dialog asks for the wiki's folder, then every tiddler and
  draft is written to its file. In a folder that already has other tiddler files, it asks
  before it loads them, and keeps the wiki's version of a tiddler that differs as a conflict
  copy. Clearing "Save each tiddler to a file of its own" in its settings saves the wiki as one
  file again, and deletes no file.
- Native Saver and its companion are unchanged.

## 0.48.1

- **A compressed backup copied over the wiki file opens ready to save**, instead of saying the
  file "has changes that this page does not have", including backups made by 0.45.0 to 0.48.0.
  When another copy replaces the wiki file with a compressed backup while a tab is open, the
  conflict lists what changed and offers "Combine and save".
- **On a conflict, "Export this page's changes" leaves out the untouched tiddler behind an
  open draft.** Importing the export after "Reload" keeps the file's newer version alongside
  the draft, and a new draft whose title matches a tiddler added in the file no longer says
  that tiddlers were deleted on this page.

## 0.48.0

- **Open tabs of the same wiki stay in sync over http(s)**, with "Keep open tabs in sync"
  (enabled by default). Tiddler creations, edits and deletions appear in the other tabs
  without marking them dirty, while each tab keeps its own open tiddlers and state. A tiddler
  open for editing shows "Being edited in another tab" elsewhere, a save updates the other
  tabs without saving again or reporting a conflict, and a saved plugin or script offers
  "Reload" (or says to open the saved file on a website wiki).
- **In Firefox and Safari, Native Saver and its companion save in the loader and on PUT
  servers** (such as WebDAV and TiddlyStow), where no file picker is needed: backups, conflict
  checks and moving images out work there too, and new empty wikis in the loader offer "With
  the Native Saver plugin". From disk (`file://`) and on other websites, TiddlyWiki downloads
  a copy as before.
- **In the loader, a moved or deleted folder says "Not found"** instead of "Something went
  wrong", saves to the same wiki file wait their turn, and adding or removing folders in two
  loader tabs no longer overwrites one with the other.
- **Fixes to conflicts, servers and the companion**: "Combine and save" before the first save
  of a visit remembers the file's version for the save that follows, and leaves disabled
  plugins, raw markup and startup actions to a reload; "Replace" without backups asks for
  folder access before reading the file; WebDAV `204` answers to `OPTIONS` are accepted; and
  "Put the files back into the wiki" ignores a second click while it runs.
- **Faster folder listings** in the plugin and the loader, by reading files in batches of 64,
  and two writes to the same new path beside the wiki no longer race.

## 0.47.0

- **The settings say how many backups a lower "Backups to keep" deletes**, as it is typed,
  e.g. "The folder has 33 backups: the next backup deletes all but 5". Nothing is deleted
  until the next backup. Before the backups are listed, they say that a lower number deletes
  the others.

## 0.46.0

- **"Compress backups" can be disabled**, in the backup settings. The next backups are then
  plain copies: a text editor reads them, and a damaged byte spoils only itself. It is enabled
  by default, as in 0.45.0.
- **The README gives two commands that get the wiki out of a compressed backup** without a
  browser.

## 0.45.0

- **Backups are about 4 times smaller.** Each one is a page that holds the wiki compressed, and
  unzips it as it opens, in Chrome 80, Firefox 113, Safari 16.4 and later. It keeps its name
  and place, and opens as a copy, as before. Dropped onto a wiki, a backup imports as a single
  tiddler: to take tiddlers from one, open it first.

## 0.44.0

- **The companion says when the server takes no files in its folder.** In the loader, a folder
  other than `files` was accepted, but nothing was ever written there. The settings now say
  "Nothing is moved: the server does not take files in …", and that the loader takes them in
  `files` only.
- **On a WebDAV server, the folders a file goes into are created first**, with `MKCOL`: the
  companion moved nothing until `files` existed.
- **On a server, the companion no longer downloads each image it moves.** It read the file
  back twice, to find a free name and to check the write: it now asks for its size, by HEAD.
- **For other plugins, the files beside the wiki have `entry()` and `canWrite()`**: a file's
  size and date without its content, and whether the server takes a new file at a path.
- **In Firefox and Safari, a wiki file dropped on the loader's page fills its form**, as one
  chosen with "Keep it in this browser". The browser used to open the file instead.
- **The project site shows what the plugin does with changes made elsewhere**, beside a
  screenshot of its dialog. `npm run screenshot` retakes it with the settings'.

## 0.43.0

- **On a conflict, the lists say which tiddlers are new or deleted**, and show yours first: up
  to 10 in the dialog, then a count such as "and 2 system tiddlers", which opens the settings
  with the full lists. "Reading the file…" stands in their place until they are known.
- **A title in the conflict dialog opens its tiddler**, and closes the dialog: it used to open
  behind it. The conflict stays in the status.
- **The likely action is the main button**: "Reload" first, when this page changed nothing,
  else "Combine and save", where it is offered.
- **The conflict text says more**: that the file changed while the tab was in the background,
  when the tab finds it coming back into view; that "Combine and save" keeps the file's version
  first too; and how to keep this page's changes after "Reload", with the export.
- **A dialog that opens by itself puts the focus on its text**, not on an action: a key
  pressed while typing does nothing. One opened by a click or a save still focuses its first
  action.
- **A backup opened from disk says where its images show**: when its tiddlers point to
  `files`, its settings say that the loader shows them.
- **In the loader, "Download" always gives the wiki file**, and "Download with files (ZIP)"
  beside it the ZIP, for a wiki kept in the browser that has files. After the ZIP, the page says
  to unzip it and keep `files` beside the wiki file.
- **The loader says what "With the Native Saver plugin" gives**: backups, and a question before
  replacing a file changed elsewhere. When the plugin cannot be downloaded or added, the
  message says how to add the wiki without it.

## 0.42.0

- **A tab that comes back into view tells when the file changed meanwhile**, e.g. in another
  tab or by a sync tool: the dialog shows before you edit an old copy. Nothing is asked: a file
  Chrome does not allow yet is left to the next save.
- **On a conflict, the status and the dialog list what changed**: the tiddlers changed in the
  file, on this page, and on both sides. "Export this page's changes" downloads this page's as
  JSON, to import after "Reload".
- **"Combine and save"**: when no tiddler changed on both sides, it takes the file's changes
  into this page, then saves both. It keeps the file's version first, as "Replace" does. A
  change in the file to a plugin, the core or the saver's settings is left to a reload.
- **New empty wikis in the loader come with Native Saver**, unless "With the Native Saver
  plugin" is unticked. Only where the plugin saves: in Firefox, Safari or Chrome on Android, a
  new wiki has none.
- **In the loader, "Download" gives a ZIP of the wiki file and its files**, for a wiki kept in
  the browser whose `files` folder has files, e.g. images the companion moved out. When the
  files cannot go in a ZIP, the wiki file comes alone, with the reason.
- **A backup opened in the loader shows the images the companion moved out**, from `files`
  beside the wiki. A backup opened from disk still does not.
- **The companion lists the files no tiddler points to**, with their sizes, to delete by hand.
  **"Put the files back into the wiki"** reads them back into their tiddlers, after asking, and
  disables moving files out.

## 0.41.1

- **On a server, a refused check before a save is no longer a conflict.** After a save, an
  error such as an expired login said the file "was changed elsewhere", and a server that
  compresses its pages and gives no ETag said so at every save. A save the server refuses shows
  the dialog once, without an alert at each autosave.
- **A file of the wiki's folder that cannot be read no longer stops saves with "Keep backups"**,
  e.g. a temporary file another program deletes meanwhile. The plugin no longer forgets the
  folder for it, and in the loader the backups no longer stop for the visit.
- **Enabling "Keep backups" lists the backups already in the folder at once.** Selecting the
  file, then the folder again, keeps a conflict or "Allow saving" in the settings.
- **The save button's filename names a new wiki file only when it is an HTML filename**, as
  "Wiki filename" does. A backup whose name is taken takes the next millisecond, instead of
  stopping the save.
- **Fixes in the loader**: "Remove" takes off a wiki kept in the browser whose files are gone.
  The access page shows a request that fails, and a wiki removed meanwhile. A drop in Firefox
  or Safari no longer throws. A write whose file cannot be closed is aborted, so no swap file
  stays, in the plugin too.
- **`npm run site` serves the built site on localhost**, as GitHub Pages does.

## 0.41.0

- **In the loader, the plugin saves by PUT**, as on any web server that takes it, e.g.
  TiddlyStow v2 or WebDAV. The save names the version the page read, so that one over a version
  it does not know is refused, and the dialog offers "Reload" and "Replace". "Keep backups"
  writes the backups beside the wiki by PUT too. No file to choose, no permission to allow: the
  settings show the file. A server that gives no ETag does not check saves; the settings say so.
- **The loader is a file server with rules**: a PUT creates files under `files/` and
  `backups/`, and replaces them under `files/` only; only dated backups can be deleted; a folder
  lists itself as JSON. File Uploads' own PUT uploader works there with no plugin of ours.
- **"Install app" in the settings**, in the loader: it puts the wiki among your computer's
  apps, in a window of its own with its icon.
- **The companion sets up File Uploads**: it selects itself as the uploader and starts the
  uploads once the files beside the wiki can be written, in the wiki's folder or by PUT in the
  loader. Setting up is two steps: install the plugins, then choose the wiki folder, which the
  loader does not need.
- **The loader's pages have the site's look**, with the buttons first. The landing page gives
  the loader's steps beside the plugin's, and its browsers table has a column for the loader.
- **Fixes**: the companion and the loader page abort the writable of a failed write, so no
  `.crswap` file stays, and the file of a failed write is removed even when Chrome still holds
  its lock for a moment. The loader's service worker opens its database once, not for every
  request. A save without the plugin over a file changed in another tab says what to do.
- **The changes of each version are in `CHANGELOG.md`**, and the README opens with what the
  three parts do, the loader first.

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
