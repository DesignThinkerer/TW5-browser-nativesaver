/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/folder.js
type: application/javascript
module-type: library

For other plugins: the folder the wiki is saved in, when they may write files beside it.

\*/
import { getSaverStyle, isEnabled, logDebug, TWWiki, usesFolder } from "./config";
import { IsThisPage, knownWikiFileName, SaveLocation } from "./location";
import { readRememberedHandle } from "./remembered";
import { loaderWiki } from "./loader";

// What the saver tells this module about itself.
interface Source {
    wiki: TWWiki;
    // The place of the last save in this page, if any.
    location(): SaveLocation | null;
    isThisPage: IsThisPage;
    // Whether the page's address reaches the files of a folder.
    pageIsIn(dir: FileSystemDirectoryHandle, wikiFileName: string | null): Promise<boolean>;
}

let source: Source | null = null;

// Called by the saver when TiddlyWiki creates it. Without a saver, there is no folder.
export function provideWikiFolder(from: Source) {
    source = from;
}

// The folder the wiki is saved in, for a plugin that writes files beside it, such as the images
// it takes out of the wiki. Gives the folder only when a file written there can be opened from
// the wiki by a relative address:
// - the plugin saves to the folder that holds the wiki, with or without backups;
// - the folder is chosen, in this visit or a remembered one, and Chrome already allows writing;
// - the page's address reaches the folder: a file:// address, or a web server that serves it.
// In the loader, the folder is the loader's, once Chrome allows writing to it.
// Otherwise gives null. Never opens a picker or a permission prompt: call it again later, e.g.
// when the status tiddler changes.
export async function wikiFolder(): Promise<FileSystemDirectoryHandle | null> {
    if (!source) {
        return null;
    }
    const { wiki } = source;
    try {
        const loader = await loaderWiki();
        if (!isEnabled(wiki) || !(loader || usesFolder(getSaverStyle(wiki)))) {
            return null;
        }
        const location = source.location();
        const dir = loader ? loader.folder : location ? location.dirHandle : await readRememberedHandle(wiki);
        if (!dir || dir.kind !== "directory" || await dir.queryPermission({ mode: "readwrite" }) !== "granted") {
            return null;
        }
        const folder = dir as FileSystemDirectoryHandle;
        if (loader) {
            return folder;
        }
        const wikiFile = location ? location.fileHandle.name : await knownWikiFileName(folder, wiki, source.isThisPage);
        return await source.pageIsIn(folder, wikiFile) ? folder : null;
    } catch (err) {
        logDebug("Could not tell the wiki's folder: %o", err);
        return null;
    }
}
