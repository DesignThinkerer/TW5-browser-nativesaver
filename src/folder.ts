/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/folder.js
type: application/javascript
module-type: library

For other plugins: the folder the wiki is saved in, and the files beside it, when they may write
there.

\*/
import { getSaverStyle, isEnabled, logDebug, TWWiki, usesFolder } from "./config";
import { IsThisPage, knownWikiFileName, SaveLocation } from "./location";
import { readRememberedHandle } from "./remembered";
import { ServerWiki } from "./put";
import { pageIsIn } from "./server";
import { handleStorage, WikiStorage } from "./storage";

// What the saver tells this module about itself.
interface Source {
    wiki: TWWiki;
    // The place of the last save in this page, if any.
    location(): SaveLocation | null;
    isThisPage: IsThisPage;
    // The wiki file on the page's server, when the server takes PUT and so saves the wiki.
    server(): Promise<ServerWiki | null>;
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
// Otherwise gives null, also on a server that takes PUT, where the server holds the folder: see
// wikiStorage(). Never opens a picker or a permission prompt: call it again later, e.g. when the
// status tiddler changes.
export async function wikiFolder(): Promise<FileSystemDirectoryHandle | null> {
    if (!source) {
        return null;
    }
    const { wiki } = source;
    try {
        if (!isEnabled(wiki) || !usesFolder(getSaverStyle(wiki)) || await source.server()) {
            return null;
        }
        const location = source.location();
        const dir = location ? location.dirHandle : await readRememberedHandle(wiki);
        if (!dir || dir.kind !== "directory" || await dir.queryPermission({ mode: "readwrite" }) !== "granted") {
            return null;
        }
        const folder = dir as FileSystemDirectoryHandle;
        const wikiFile = location ? location.fileHandle.name : await knownWikiFileName(folder, wiki, source.isThisPage);
        return await pageIsIn(folder, wikiFile) ? folder : null;
    } catch (err) {
        logDebug("Could not tell the wiki's folder: %o", err);
        return null;
    }
}

// The files beside the wiki, for a plugin that writes files there: by HTTP, on a web server
// that takes PUT, which saves the wiki and holds its folder; else through the folder's handle,
// when wikiFolder() gives it. Otherwise null. Asks nothing, like wikiFolder().
export async function wikiStorage(): Promise<WikiStorage | null> {
    if (!source || !isEnabled(source.wiki)) {
        return null;
    }
    try {
        const server = await source.server();
        if (server) {
            return server.storage;
        }
    } catch (err) {
        logDebug("Could not tell the wiki's server: %o", err);
        return null;
    }
    const folder = await wikiFolder();
    return folder ? handleStorage(folder) : null;
}
