/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/folder.js
type: application/javascript
module-type: library

For other plugins: the folder the wiki is saved in, and the files beside it, when they may write
there.

\*/
import { getSaverStyle, isEnabled, logDebug, TWWiki, usesFolder, wikiFileNameSetting } from "./config";
import { withNamedSaveLock, withSaveLock } from "./conflict";
import { givenWikiFileName, IsThisPage, knownWikiFileName, SaveLocation } from "./location";
import { readRememberedHandle } from "./remembered";
import { ServerWiki } from "./put";
import { pageIsIn } from "./server";
import { handleStorage, WikiStorage } from "./storage";

// What the saver tells this module about itself.
interface Source {
    wiki: TWWiki;
    // The place of the last save in this page, if any.
    location(): SaveLocation | null;
    // The wiki file's name as the saver already knows it (from startup or the last save), if any.
    wikiFileName?(): string | null;
    isThisPage: IsThisPage;
    // The wiki file on the page's server, when the server takes PUT and so saves the wiki.
    server(): Promise<ServerWiki | null>;
    // Whether TabSync is currently applying or dispatching an edit or deletion of `title` from another tab.
    isPeerChange?(title: string): boolean;
}

let source: Source | null = null;
let cachedStorage: { folder: FileSystemDirectoryHandle, storage: WikiStorage } | null = null;
let cachedWikiFile: { folder: FileSystemDirectoryHandle, name: string } | null = null;

async function sameFolder(a: FileSystemDirectoryHandle, b: FileSystemDirectoryHandle): Promise<boolean> {
    return a === b || (typeof a.isSameEntry === "function" && await a.isSameEntry(b).catch(() => false));
}

// Called by the saver when TiddlyWiki creates it. Without a saver, there is no folder.
export function provideWikiFolder(from: Source) {
    source = from;
    cachedStorage = null;
    cachedWikiFile = null;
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
    const current = source;
    const { wiki } = current;
    try {
        if (!isEnabled(wiki) || !usesFolder(getSaverStyle(wiki)) || await current.server()) {
            return null;
        }
        const location = current.location();
        const dir = location ? location.dirHandle : await readRememberedHandle(wiki);
        if (!dir || dir.kind !== "directory" || await dir.queryPermission({ mode: "readwrite" }) !== "granted") {
            return null;
        }
        const folder = dir as FileSystemDirectoryHandle;
        const known = (current.wikiFileName && current.wikiFileName())
            || (cachedWikiFile && await sameFolder(cachedWikiFile.folder, folder) ? cachedWikiFile.name : null);
        const wikiFile = location ? location.fileHandle.name : await knownWikiFileName(folder, wiki, current.isThisPage, known);
        if (wikiFile && !location) {
            cachedWikiFile = { folder, name: wikiFile };
        }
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
    if (!folder) {
        return null;
    }
    if (cachedStorage && await sameFolder(cachedStorage.folder, folder)) {
        return cachedStorage.storage;
    }
    const storage = handleStorage(folder);
    cachedStorage = { folder, storage };
    return storage;
}

// Runs `run` under the Web Lock shared by tabs saving this wiki file (unless the wiki saves by PUT
// on a server that checks ETags, which serialises conditional writes itself).
export async function withWikiSaveLock<T>(run: () => Promise<T>): Promise<T> {
    if (!source) {
        return run();
    }
    const current = source;
    const server = await current.server().catch(() => null);
    if (server) {
        return server.checks === true ? run() : withNamedSaveLock(server.name, run);
    }
    const location = current.location();
    if (location) {
        return withSaveLock(location, run);
    }
    const { wiki } = current;
    const known = (current.wikiFileName && current.wikiFileName()) || null;
    let fileName: string | null = wikiFileNameSetting(wiki) || known;
    if (!fileName) {
        const remembered = await readRememberedHandle(wiki);
        if (remembered && remembered.kind === "file") {
            fileName = remembered.name;
        } else if (remembered && remembered.kind === "directory") {
            const folder = remembered as FileSystemDirectoryHandle;
            const cached = cachedWikiFile && await sameFolder(cachedWikiFile.folder, folder) ? cachedWikiFile.name : null;
            fileName = await knownWikiFileName(folder, wiki, current.isThisPage, cached).catch(() => null);
            if (fileName) {
                cachedWikiFile = { folder, name: fileName };
            }
        }
    }
    if (!fileName) {
        fileName = await givenWikiFileName(wiki);
    }
    if (!fileName) {
        throw new Error("Cannot lock saves: the wiki file's name in the folder is not known yet.");
    }
    return withNamedSaveLock(fileName, run);
}

// True while TabSync is applying or dispatching an incoming edit or deletion of `title` from another open tab.
export function isPeerChange(title: string): boolean {
    return Boolean(source && source.isPeerChange && source.isPeerChange(title));
}
