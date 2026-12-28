# Checking by hand

`npm test` covers the saver's logic, the pages as TiddlyWiki renders them, and the main flows
in Chrome with a stand-in file picker. It cannot reach Chrome's real file picker and permission
prompt, files on a real disk, Edge or Android. Before a release that changes saving, go through
this list in Chrome on a computer, with the plugin built by `npm run build`.

## One file, over http(s)

Serve a folder with a wiki in it: `python3 -m http.server --bind 127.0.0.1`.

1. Open the wiki. The dialog opens with the focus on its text: Enter does nothing, and Tab
   reaches its choices. Esc closes it.
2. Edit a few tiddlers. Nothing opens, neither the picker nor the dialog, and the save button
   stays red.
3. Click the save button and choose the wiki's file. The file on disk has the changes.
4. Edit again. The file is updated without a picker.
5. Close the tab and open the wiki again. "Allow saving" opens Chrome's prompt. Refuse it: the
   status says Chrome did not allow saving, and no picker opens. Click "Allow saving" again and
   select "Allow on every visit": the wiki is saved, and the next visit saves without asking.
6. Open the wiki in two tabs. Save in the first, then switch to the second: before any edit,
   its dialog says the file was changed while this tab was in the background, with the focus
   on its text, and "Reload" is its main button. Create a tiddler in each tab, then save the
   second: the dialog lists each side's tiddler, marked "(new)". Click one: it opens, and the
   dialog closes. "Export this page's changes" downloads the second's, and the dialog says to
   drag the file into the wiki after "Reload". Delete a tiddler in the second: the dialog lists
   it, marked "(deleted)", and says the export does not include it. Its first button is
   "Combine and save", which downloads the file's version, then saves both sides' changes.
   Edit the same tiddler in both tabs: no "Combine and save". Try "Save to a different file",
   "Reload" and "Replace", which first downloads the file's version as
   `<name>.replaced-<time>.html`. Then add a line to the file in a text editor and click the
   save button: the same dialog.
7. Delete the file on disk, then save: the plugin asks for a file, without an alert box.

## A wiki from a website

8. On the project site, open the demo, save it to a file, edit, then refresh the page. The
   dialog says "This page is the website's version" and names the file. Open that file with
   Ctrl+O: it has the changes.

## One file, from disk (`file://`)

9. Open the wiki from disk, save and choose its file. After closing and opening it again, the
   first save asks for the file again.
10. Enable "Remember the wiki file between visits", save, close and open again: the save needs
    "Allow saving" at most, not the picker. The status says that the browser asks again on each
    visit, even after "Allow on every visit": Chrome offers it here, but does not keep it.
11. Change the file in another tab, then save: the dialog offers "Reload", names the file it
    opens, and opens the file's version.

## With backups

12. Enable "Keep backups" and save: Chrome asks for a folder, with a single prompt for access
    that allows editing. Choosing a folder without the wiki file asks before creating it there
    (wiki opened from disk).
13. Save a few times: `backups/<wiki name>/` gets a dated copy at the first save only. Set
    "Minutes between backups" to 0 and save a few times: one copy per save, and no more than
    "Backups to keep". Type a "Backups to keep" lower than the number of copies: a note says
    how many the next backup deletes, before any is deleted. Each copy is about a quarter of
    the wiki file's size. Double-click one in the file manager: it opens as the wiki, also in
    Firefox and Safari. Disable "Compress backups" and save: the new copy is the size of the
    wiki file, and a text editor reads it.
14. Change "Wiki filename": the next save writes the new file, and backups go to a folder named
    after it.
15. The settings show the backups as a tree: folders that open and close, then the files,
    oldest first. Click a file: it opens in a new tab, its settings say it is a copy, and
    saving there downloads it. For a wiki opened from disk, or served from its folder as in
    steps 1 to 7, the tab's address is the backup file. For the demo on the project site, the
    address starts with `blob:`; leave the wiki's tab in the background until Chrome asks for
    permission again, then click a backup: it still opens.

## A wiki that is slow to render

16. Set a password (Tools, "set password") on a wiki of 30 MB or more, so that rendering takes
    over 5 seconds. "Choose the wiki file" in the dialog still opens the picker, and the save
    completes.

## The plugin library

After the Pages workflow has run:

17. In a wiki with an earlier version (0.23.0 or later), open Control Panel, Plugins, "Get more
    plugins", then "Native Saver" ("HTML Native File System Saver" up to 0.39.0). The plugin is
    listed with the new version; "update" installs it, and the wiki asks to be saved and
    reloaded. File Uploads is listed "With 1 sub-plugins available": Native Saver Companion,
    which installs with File Uploads.

## Other browsers

18. Edge on a computer: steps 1 to 5.
19. Chrome on Android: steps 1 to 4. Then, with a wiki opened from a file: steps 9, 10 and 12.
    With backups, change the wiki's title and save: the same file is written, and a refresh
    shows the new title. Change the file in another tab and save: the dialog offers "Reload"
    when the folder chosen is the file's own, and not when it is another folder.
20. Firefox or Safari, from disk or on a website that does not take `PUT`: the settings say the
    browser cannot save to files directly, and saving downloads the wiki as TiddlyWiki does
    without the plugin.

## Files beside the wiki

`npm test` runs the saver, the companion and File Uploads together in Chrome, in a copy of the
demo served from its folder, and in the loader. It cannot open a wiki from disk with Chrome's
pickers, and does not open File Uploads' plugin library. The demo (`npm run build-site` writes
it to `dist/site`) has the three plugins; the companion sets File Uploads up.

21. Open the demo: no dialog opens. In the settings of its first note, enable "Keep backups"
    and choose a folder. Open `demo.html` from that folder (`file://`) and choose the folder
    again. Import an image of 100 kB or
    more: it is in `files` beside the wiki, and still shows in the wiki. Save: the wiki file
    is smaller. Open it again from disk: the image shows. Open its newest backup from disk:
    the image does not show, and the settings say that it shows in the loader.
22. Served from its folder (`python3 -m http.server --bind 127.0.0.1`): the same.
23. Import another image under the same title: `files` gets `<name>-2.png`, and the first file
    is unchanged. Delete a tiddler: its file stays.
    Click "List unused files" in the companion's settings: that tiddler's file is named, with
    its size. Click "Put the files back into the wiki": it asks, with the number of files and
    their size. "Keep them out" changes nothing. Click it again, then "Put back": "Move files
    out of the wiki" is unticked, the images show from the wiki, and the wiki file grows at the
    next save. The files stay in `files`.
24. In the demo on the website, and on Android: nothing is moved, and no alert shows.
25. In a wiki with the companion: "Get more plugins", then "SQ Plugin Library", lists File
    Uploads with the version of `demo/tiddlers/file-uploads.json`. In a wiki that got the
    three plugins from "Get more plugins", the settings of File Uploads show "nativesaver" as
    "File uploader", and "Toggle file uploads" in the page toolbar shows the uploads off,
    with nothing selected by hand: step 21 works there too. Enable the uploads with that
    button: the wiki keeps "yes" as its own setting, over the companion's.

## The loader

`npm test` runs the loader in Chrome with folders of the browser's private storage. It cannot
grant writing to a real folder, restart Chrome or install an app. Use the loader on the
project site once it is deployed, serve it with `npm run loader`, or copy the files of
`loader-VERSION.zip` into a GitHub Pages repository.

26. On the loader's page, select the folder of a wiki with the plugin, allow saving, and add
    it. Open it: no dialog opens, and the settings show "Saved by the server", the wiki's
    filename, and "Save to" disabled. Save: the file changes, without a picker. Open the wiki
    in a second tab and save there, then save in the first: its dialog says the file was
    changed elsewhere, "Reload" opens the second tab's version, and nothing was replaced.
27. Enable "Keep backups" and save: `backups/<wiki name>/` gets a copy, and the settings list
    it. Click it: it opens in a new tab at its address in the loader, as a copy. With the
    companion, an image moved out shows in it.
28. Close Chrome, open it, and open the wiki's bookmark. Select "Allow access", then "Allow on
    every visit". Restart Chrome and open the bookmark again: the wiki opens and saves without
    asking.
29. Give two wikis different icons (`$:/favicon.ico`), and install them as apps with "Install
    app" in the plugin's settings: Chrome's prompt shows the wiki's title and icon, and each
    app opens in its own window, with its own icon, and saves. In the app, the settings have
    no "Install app". Chrome's menu installs a wiki too.
30. With the companion, in step 26's wiki: import an image of 100 kB or more, without choosing
    or selecting anything. It is in `files` beside the wiki, by PUT, and shows from its address
    in the loader. In the companion's settings, "Folder beside the wiki file" set to another
    name: the settings say that the server does not take files there, and an image is not
    moved, without an alert. Back to `files`: the image is moved.
31. In the loader, open a wiki with File Uploads and the PUT uploader, both from the SQ Plugin
    Library, with "PUT" selected as the uploader and no plugin of ours: import an image of 100 kB
    or more. It is in `files` beside the wiki, and shows from its address. Import it again under
    the same title: the file is replaced.
32. In step 26's wiki, delete the wiki file and save: it is back. Move the folder elsewhere and
    save: the dialog says to add it again, without an alert.
33. On the loader's page, select an empty folder: the form shows its name under "Folder", and
    "Wiki file" offers "New empty wiki, from tiddlywiki.com", "With the Native Saver plugin"
    ticked, with "Keeps backups, and asks before replacing a file changed elsewhere" under it.
    Click "Add": the folder gets the latest TiddlyWiki, named after the wiki, and the wiki
    opens with the plugin, whose settings say "Saved by the server", and saves. Untick it
    in another empty folder: the new wiki has no plugin, and saves too. In another empty
    folder, select "New empty wiki, prerelease from tiddlywiki.com": the new wiki's version, in
    Control Panel, Info, ends with "-prerelease".
34. Drag a wiki's folder from the file manager onto the loader's page: Chrome asks to allow
    saving to it, then the form shows the folder and its HTML files, as after "Select a
    folder". Refuse the next drop: the page says Chrome did not allow it, and shows no form.
    Drop a file: the page says to drop its folder.
35. In Firefox, open the loader: no "Select a folder", and no question about the site's data.
    Click "Keep it in this browser", choose a wiki file of your computer under "File from this
    computer" and add it: Firefox asks to keep the site's data; the wiki opens and saves, and
    "Download" gives the saved version. With the companion, import an image of 100 kB or more,
    and open the loader again: "Download" still gives the wiki file alone, which the
    page says, and "Download with files (ZIP)" a ZIP of the wiki file and `files`, which the
    system's own tool opens.
    "Remove" asks, then deletes it. Select "New empty wiki, from tiddlywiki.com": "With the
    Native Saver plugin" is ticked, and the new wiki opens with the plugin ("Saved by the
    server") and saves. Drop a wiki file onto the
    page: the form shows it as "File from this computer", with a name after it. Drop a file of
    another type: the page says to drop an HTML file. Then the same in Safari,
    which may not save: its service worker may lack `createWritable()`. Note what each browser
    does in the issue.
36. Put a video of a few minutes, e.g. an MP4, in `files` beside a wiki in the loader, and
    show it in a tiddler: `<video controls src="files/clip.mp4"></video>`. Jump ahead in it: it
    plays from there at once.
37. Open a wiki with the plugin in [TiddlyStow v2](https://btheado.github.io/tiddlystow/v2):
    the settings show "Saved by the server". Save: the file changes. Note in the issue whether
    the settings say "This server does not check saves" and, with "Keep backups", "This server
    does not list its files".
38. Serve a wiki's folder with a WebDAV server, e.g. `rclone serve webdav .`, and open the wiki
    at its address: the settings show "Saved by the server". Enable "Keep backups" and save
    twice: `backups/<wiki name>/` gets a copy each time, and the settings list both. Select
    "Save each tiddler to a file of its own", save and reload: the settings say "Tiddler files
    cannot be kept here: the wiki is saved as one file", and no `tiddlers` folder is made.

## Tiddler files

`npm test` runs Native Saver Tiddlers in Chrome in the loader, and through the handle of a
folder the wiki is served from. It cannot open a wiki from disk with Chrome's pickers, where
access ends with the tab. In a copy of a wiki with a few tiddlers and the plugin, with
`nativesaver-tiddlers-X.json` from `npm run build`:

39. Drag the file into the wiki opened from disk, save and reload: the wiki is saved as one
    file, as the plugin's settings say. Select "Save each tiddler to a file of its own", save
    and reload: the dialog asks for the folder, not the file. Choose it and allow access:
    `tiddlers` has a file for each tiddler,
    `drafts` one for each draft, and the plugin's settings say where they go. The wiki file
    has `nativesaver-tiddlers-manifest` in its `<head>`.
40. Edit a tiddler: its file changes within a few seconds, and the wiki file does not. Hide
    the tab: the wiki file is saved. Create a tiddler of type `text/css`: its file is a `.tid`
    file, with the CSS as you typed it.
41. Close the tab. In an editor, change one tiddler's file, delete another and add a third.
    Open the wiki: it shows the old version until "Allow saving", then the three changes,
    without a reload and without an alert.
42. Edit a tiddler, and change its file in an editor before the edit is written: an alert
    names the conflict, the file's version is in the wiki, and yours is beside it, with
    "(conflict" and the date after its title.
43. Copy the wiki file alone to an empty folder and open it there: no tiddler is deleted, and
    the folder gets the files. Put it in a folder with other tiddler files, without its own:
    an alert sends to the plugin's settings, which ask. Load the files: each replaces its
    tiddler, and the wiki's version is beside it, with "(conflict" after its title.
    With "Keep backups", edit a tiddler, save, and close the tab. Copy the backup before that
    edit over the wiki file, and open it: once you allow access, an alert says that the wiki file
    is a backup. In the plugin's settings, keep the backup's tiddlers: the tiddler's file goes
    back, and `backups` gets a `replaced-tiddlers` file with the edit. Do it once more with the
    first tab still open: that tab shows a conflict, and does not save over the backup.
44. Clear "Save each tiddler to a file of its own": the wiki file is saved at once, without
    `nativesaver-tiddlers-open` in its `<head>`. Edit a tiddler: the wiki file changes, its
    own file does not. Select the setting again: that edit is in its file.
45. In [TiddlyStow v2](https://btheado.github.io/tiddlystow/v2), with the plugin: the settings
    say "Tiddler files cannot be kept here: the wiki is saved as one file", and saves work as
    before. With a password set: "The wiki has a password: it is saved as one file".
46. In a folder that OneDrive or iCloud keeps online only: note in the issue how long the wiki
    takes to open, and whether the files are downloaded.
47. In the demo, follow the three steps of its last note: `tiddlers` in the folder then has a
    file for each tiddler. In a wiki with Native Saver, "Get more plugins", then "Native
    Saver", lists Native Saver Tiddlers.
48. Put the wiki file, without its own `tiddlers`, beside the `tiddlers` folder of a wiki of
    TiddlyWiki on Node.js that has an image, and open it from disk: the plugin's settings name
    a `.meta` file, and that folder does not change. Serve the plugin's own `tiddlers` with
    TiddlyWiki on Node.js, edit an image there, stop it, and open the wiki file again: the
    image is still in the wiki, and the settings name its `.meta` file.
49. In the loader, open a wiki in two tabs. Set a password in the first and save: the second
    shows "The password was changed in another tab" above the story, and an edit there is not
    saved. "Reload" there asks for the password.
50. In the loader, open a wiki in two tabs. In the second, edit a tiddler without confirming,
    and save. Save an edit in the first: the save button of the second is red again, and
    closing that tab asks. Cancel the draft there and save in the first: the button is not red.
51. In a copy of the demo opened from its folder, create a folder `files/blocked.png` there, then
    import two images of 100 kB or more, one of them named `blocked.png`. The other is moved
    out. One alert says that a file could not be moved, and the companion's settings list
    `blocked.png` with the reason. Save twice: no new alert. Delete the folder and click "Try
    again": the image is moved, and the list is gone.
52. On an Android phone, in Chrome, add a wiki from a folder to the loader, and open it in
    another tab. Edit and save. Switch to another app for a minute, come back, edit and save:
    the save is written. Close the loader's tab and do the same. If the save is refused, its
    text names the loader's address: open it in another tab, click "Allow access", go back and
    save. The save is written, with the edit.
53. On a WebDAV server behind a login, e.g. of a reverse proxy, open a wiki and save. End the
    session, e.g. delete its cookie, then edit and save: the save fails with the server's
    reason, or says that the server did not save the file or sent the save to another address.
    The save button stays red. Log in again in another tab, then save: the save is written.
