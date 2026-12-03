/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/location.js
type: application/javascript
module-type: library

Where saves go: the file or folder the user picks, or the one remembered.

\*/
import { logDebug, SaverStyle, setting, TWWiki, UNIQUE_PLUGIN_ID, wikiFileNameSetting } from "./config";
import { getWikiFileName, isServedFromFS, pageFileName } from "./page";
import { errorName, goneMessage, locationError, notAllowedMessage, SaveError } from "./errors";
import { folderExists, hasFile } from "./files";
import { getIndexedDBKey, pageHash, readRememberedHandle, readStoredHandle, storeHandle, tryCreateHandleStore } from "./remembered";

// The pickers' id. Chrome opens a picker in the folder chosen last with the same id on the same
// site, and all pages opened from disk are one site: each wiki has its own, from its address.
// Made when the wiki opens (see the saver's startup), so that a click opens the picker at once.
let pickerIdMade: Promise<string> | null = null;
export function pickerId(): Promise<string> {
    if (!pickerIdMade) {
        // Letters, digits, "_" and "-", at most 32 characters, or Chrome throws.
        pickerIdMade = pageHash().then(hash => hash.slice(0, 32), () => UNIQUE_PLUGIN_ID);
    }
    return pickerIdMade;
}

// Asks for the wiki file. The picker starts in the folder used last time (same id) with the
// page's own file name filled in. Whatever file is chosen is used without asking again: the picker
// has already emptied it, and Chrome asks before replacing an existing file.
const requestFileHandle = async (wiki: TWWiki) => {
    const handle = await window.showSaveFilePicker({
        types: [{
            description: "HTML file",
            accept: {
                "text/html": [
                    ".html",
                    ".htm"
                ]
            }
        }],
        id: await pickerId(),
        suggestedName: pageFileName() || await getWikiFileName(wiki)
    } as any);
    logDebug("Received file handle: %o", handle)
    return handle;
}

// Asks the user for the folder that holds the wiki file. The picker opens in the folder of
// `startIn` when given (the file chosen before, in one-file mode). Write access is asked for
// with the folder: without it, the first save asks again, and needs a click to.
const requestDirectoryHandle = async (startIn?: FileSystemHandle) => {
    const handle = await window.showDirectoryPicker({
        id: await pickerId(),
        mode: "readwrite",
        ...(startIn ? { startIn } : {})
    } as any);
    logDebug("Received directory handle: %o", handle)
    return handle;
}

// Whether a file has this page's revision mark: the page was opened from it, or saved it.
export type IsThisPage = (file: File) => Promise<boolean>;

// The names of the HTML files directly in `dir`: those with this page's revision mark, and all.
async function htmlFilesIn(dir: FileSystemDirectoryHandle, isThisPage: IsThisPage): Promise<{ own: string[], all: string[] }> {
    const own: string[] = [];
    const all: string[] = [];
    for await (const [name, handle] of dir.entries()) {
        if (handle.kind === "file" && /\.html?$/i.test(name)) {
            all.push(name);
            if (await isThisPage(await (handle as FileSystemFileHandle).getFile())) {
                own.push(name);
            }
        }
    }
    return { own, all };
}

// The wiki file's name when the user said it, or the page's address does: "Wiki filename", else
// the file the page was opened from. A page from a website with neither has no file yet, and is
// named as TiddlyWiki names downloads, from its title. A page opened from disk has a file,
// whose name owes nothing to the wiki's title: it is looked for in the folder.
async function givenWikiFileName(wiki: TWWiki): Promise<string | null> {
    const named = wikiFileNameSetting(wiki) || pageFileName();
    return named || isServedFromFS() ? named : getWikiFileName(wiki);
}

// The wiki file's name in `dir`, as far as it can be told without asking. For a page opened
// from disk at an address without a name, that is the one file in `dir` with this page's
// revision mark; null when no file or several have it, or the folder cannot be read.
export async function knownWikiFileName(dir: FileSystemDirectoryHandle, wiki: TWWiki, isThisPage: IsThisPage): Promise<string | null> {
    const given = await givenWikiFileName(wiki);
    if (given) {
        return given;
    }
    try {
        const { own } = await htmlFilesIn(dir, isThisPage);
        return own.length === 1 ? own[0] : null;
    } catch (err) {
        logDebug("Could not look for the wiki file in the folder: %o", err);
        return null;
    }
}

// Asks before saving the wiki as a new file in a folder that doesn't have it.
async function confirmNewFileIn(dir: FileSystemDirectoryHandle, name: string, interactive: boolean): Promise<void> {
    if (await hasFile(dir, name)) {
        return;
    }
    if (!interactive) {
        throw new SaveError(`"${dir.name}" has no "${name}".`, undefined, "ask");
    }
    if (!window.confirm(`"${dir.name}" has no "${name}".\n\nDo you wish to save the wiki there as a new file?`)) {
        throw new SaveError(`"${dir.name}" has no "${name}".`, undefined, "cancelled");
    }
}

// The wiki file's name in `dir`. A wiki opened from disk has its own file somewhere, and a
// folder remembered from an earlier visit (`remembered`) had the wiki file: the user is asked
// where the file would be created, or cannot be told for sure:
// - a name that is given, and a folder without it: whether to create the file;
// - no name, and one file with this page's revision mark: that file, without a question;
// - no HTML file: whether to create one, named as TiddlyWiki names downloads;
// - one HTML file: whether it is the wiki;
// - several: "Wiki filename" has to say which.
// Declining stops the save, like cancelling the picker. Autosaves don't ask: they stop, for a
// save to ask.
export async function wikiFileNameIn(dir: FileSystemDirectoryHandle, wiki: TWWiki, isThisPage: IsThisPage, interactive = true, remembered = false): Promise<string> {
    const given = await givenWikiFileName(wiki);
    if (given) {
        if (isServedFromFS() || remembered) {
            await confirmNewFileIn(dir, given, interactive);
        }
        return given;
    }
    const { own, all } = await htmlFilesIn(dir, isThisPage);
    if (own.length === 1) {
        return own[0];
    }
    if (all.length === 0) {
        const name = await getWikiFileName(wiki);
        await confirmNewFileIn(dir, name, interactive);
        return name;
    }
    if (all.length > 1) {
        throw new SaveError(`"${dir.name}" has several HTML files. Set "Wiki filename" to the one you opened.`, undefined, "choose");
    }
    const doubt = `"${all[0]}" in "${dir.name}" may not be the file you opened.`;
    if (!interactive) {
        throw new SaveError(doubt, undefined, "ask");
    }
    if (!window.confirm(`${doubt}\n\nDo you wish to save the wiki to it?`)) {
        throw new SaveError("Not saved: no file was chosen.", undefined, "cancelled");
    }
    return all[0];
}

interface IndexedDBCacheable<T> {
    // Asks the user; `previous` is the handle remembered for the other save style, if any.
    requestNew(previous?: FileSystemHandle): Promise<T>;
    oldIsValid(old: any): old is T;
    // What the user chooses, for messages: "file" or "folder".
    kind: string;
}

// A handle, whether the user just picked it, and whether it is stored for the next visits.
interface CachedHandle<T> {
    handle: T;
    picked: boolean;
    remembered: boolean;
}

// The remembered handle, or a new one the user picks. `interactive` is false for autosaves,
// which never open a picker or a permission prompt: they stop, for a save to ask.
async function getCachedHandle<T extends FileSystemHandle>(wiki: TWWiki, cacheable: IndexedDBCacheable<T>, skipRemembered = false, interactive = true): Promise<CachedHandle<T>> {
    const storageKey = await getIndexedDBKey();
    logDebug("Computed storage key to be: [%s]", storageKey);
    const requestNew = (previous?: FileSystemHandle) => {
        if (!interactive) {
            throw new SaveError(`Not saved: no ${cacheable.kind} chosen yet.`, undefined, "choose");
        }
        return cacheable.requestNew(previous);
    };

    let db: IDBDatabase;
    try {
        db = await tryCreateHandleStore(wiki);
    } catch (err) {
        logDebug("Could not get handle store due to error, must request file location from user: %o", err);
        return { handle: await requestNew(), picked: true, remembered: false };
    }

    try {
        const previousHandle = skipRemembered ? undefined : await readStoredHandle(db, storageKey);

        if (cacheable.oldIsValid(previousHandle)) {
            logDebug("Found a previous file handle so try to avoid duplicate requests to user for file location %o", previousHandle);
            try {
                // Only ask when needed: requesting needs a click and may show a prompt.
                let status = await previousHandle.queryPermission({ mode: "readwrite" });
                if (status !== "granted" && !interactive) {
                    throw new SaveError(`Your browser needs permission to save to "${previousHandle.name}".`, undefined, "allow");
                }
                if (status !== "granted") {
                    status = await previousHandle.requestPermission({ mode: "readwrite" });
                }
                logDebug("Permission for RW on the previous handle: %o", status);
                if (status === "granted") {
                    return { handle: previousHandle, picked: false, remembered: true };
                }
                // Refused: say so, rather than opening a picker the user did not ask for.
                throw new SaveError(notAllowedMessage(previousHandle.name), undefined, "allow");
            } catch (err) {
                logDebug("Could not get permission for the previous handle: %o", err);
                if (err instanceof SaveError) {
                    throw err;
                }
                if (errorName(err) === "SecurityError") {
                    // Asking needs a click. Ask for permission then, rather than for another file.
                    throw new SaveError(`Your browser needs permission to save to "${previousHandle.name}".`, err, "allow");
                }
            }
        }

        const previous = previousHandle && typeof previousHandle === "object" && "kind" in previousHandle ? previousHandle as FileSystemHandle : undefined;
        const handle = await requestNew(previous);
        let remembered = false;
        try {
            await storeHandle(db, storageKey, handle);
            remembered = true;
            logDebug("Successfully saved file handle %o to object store.", handle);
        } catch (err) {
            logDebug("Could not save file handle %o to object store (user will have to select file once they refresh): %o",
                handle, err);
        }

        return { handle, picked: true, remembered };
    } finally {
        db.close();
    }
}

export const getFileHandle = (wiki: TWWiki, skipRemembered = false, interactive = true) => {
    function isFileHandle(obj: any): obj is FileSystemFileHandle {
        return obj && obj.kind === "file";
    }

    return getCachedHandle(wiki, {
        requestNew: () => requestFileHandle(wiki),
        oldIsValid: isFileHandle,
        kind: "file"
    }, skipRemembered, interactive);
}

// `startIn`: where the folder picker opens when nothing else is known, such as the file used so far.
// `fileName` is the wiki file's name in a folder the user just picked. It is found before the
// folder is remembered, so that a folder whose question the user declines is not kept.
export const getDirectoryHandle = async (wiki: TWWiki, isThisPage: IsThisPage, skipRemembered = false, startIn?: FileSystemHandle, interactive = true) => {
    function isDirectoryHandle(obj: any): obj is FileSystemDirectoryHandle {
        return obj && obj.kind === "directory"
    }

    let fileName: string | undefined;
    const cached = await getCachedHandle(wiki, {
        requestNew: async previous => {
            const handle = await requestDirectoryHandle(previous || startIn);
            fileName = await wikiFileNameIn(handle, wiki, isThisPage);
            return handle;
        },
        oldIsValid: isDirectoryHandle,
        kind: "folder"
    }, skipRemembered, interactive);
    return { ...cached, fileName };
}

// The size and modification time of the wiki file right after this tab wrote it.
interface FileStamp {
    lastModified: number;
    size: number;
}

// Where the saver writes, once chosen.
export interface SaveLocation {
    style: SaverStyle;
    fileHandle: FileSystemFileHandle;
    dirHandle?: FileSystemDirectoryHandle;
    // The handle the permission was granted on (the folder, when saves go through it).
    permissionHandle: FileSystemHandle;
    // What this page knows of the file, for the check before each save:
    // - unverified: a file this page has not written yet, remembered or in a folder. Its first
    //   save compares the file with this page. A file the user just chose is theirs to replace,
    //   so it starts false; a folder's file was not chosen, only the folder.
    // - stamp: what the file looked like after this page's last write, when that was recorded.
    //   Later saves compare against it, without reading the file.
    unverified: boolean;
    stamp: FileStamp | null;
    // In the folder: the files in the folder this page has written, which it may go
    // back to without asking.
    writtenFiles: Set<string>;
    // With backups: the folder in backups/ (also the start of backup names), once known.
    backupFolder?: string;
    // In the folder: "Wiki filename" as it was when the file was found. Only a change
    // of that setting moves the saves to another file; a new title of the wiki does not.
    nameSetting: string;
    // Whether it is stored for the next visits.
    remembered: boolean;
    // Whether the user just chose it in a picker.
    picked: boolean;
    // In the loader: the wiki's name there. The loader gives the folder and the file.
    loader?: string;
}

// Whether `file`, read from the location, is as this page last wrote it.
export function isOwnWrite(location: SaveLocation, file: File): boolean {
    return !!location.stamp && location.stamp.size === file.size && location.stamp.lastModified === file.lastModified;
}

// In the folder, follows a change of "Wiki filename" made while the page is open:
// gives the location for the next save, which goes to the new file. Nothing else moves the
// saves, such as a new title of the wiki. Asks before replacing a file this page has not
// written; autosaves stop instead, for a save to ask.
export async function followWikiFileName(location: SaveLocation, wiki: TWWiki, isThisPage: IsThisPage, interactive: boolean): Promise<SaveLocation> {
    const nameSetting = wikiFileNameSetting(wiki);
    if (location.style === SaverStyle.SingleFile || location.loader || nameSetting === location.nameSetting) {
        return location;
    }
    const dir = location.dirHandle!;
    // Emptied: back to the file the folder is found to hold.
    const name = nameSetting || await wikiFileNameIn(dir, wiki, isThisPage, interactive);
    if (name === location.fileHandle.name) {
        return { ...location, nameSetting };
    }
    if (!location.writtenFiles.has(name) && await hasFile(dir, name)) {
        if (!interactive) {
            throw new SaveError(`"${dir.name}" already has "${name}".`, undefined, "ask");
        }
        if (!window.confirm(`"${dir.name}" already has "${name}".\n\nDo you wish to replace it with this wiki?`)) {
            throw new SaveError(`"${dir.name}" already has "${name}".`, undefined, "declined");
        }
    }
    logDebug("Wiki file name changed to %o", name);
    const fileHandle = await dir.getFileHandle(name, { create: true });
    // Named by the user, so not checked against this page, or against what it last wrote to
    // the previous file.
    return { ...location, fileHandle, unverified: false, stamp: null, backupFolder: undefined, nameSetting };
}

// The location remembered for `style`, or, with `skipRemembered` or none remembered, one the
// user chooses. `forgetGone` forgets the remembered one when it no longer exists.
export async function findLocation(wiki: TWWiki, isThisPage: IsThisPage, style: SaverStyle, skipRemembered: boolean, startIn: FileSystemHandle | undefined, interactive: boolean, forgetGone: () => Promise<void>): Promise<SaveLocation> {
    // Whether the remembered folder turned out to be gone. An autosave that stops because
    // nothing is chosen yet also needs a choice, but must not forget what is remembered.
    let gone = false;
    try {
        if (style === SaverStyle.SingleFile) {
            const { handle: fileHandle, picked, remembered } = await getFileHandle(wiki, skipRemembered, interactive);
            return { style, fileHandle, permissionHandle: fileHandle, remembered, picked, unverified: !picked, stamp: null, writtenFiles: new Set(), nameSetting: "" };
        }
        const nameSetting = wikiFileNameSetting(wiki);
        const { handle: dirHandle, picked, remembered, fileName } = await getDirectoryHandle(wiki, isThisPage, skipRemembered, startIn, interactive);
        if (!picked && !(await folderExists(dirHandle))) {
            gone = true;
            throw new SaveError(goneMessage(dirHandle.name), undefined, "choose");
        }
        // A remembered folder is asked about its file as a new pick is.
        const wikiFileName = fileName || await wikiFileNameIn(dirHandle, wiki, isThisPage, interactive, true);
        logDebug("Filename of wiki is: %o", wikiFileName);
        const fileHandle = await dirHandle.getFileHandle(wikiFileName, { create: true });
        // The user chose the folder, not the file in it: its first save is checked.
        return { style, fileHandle, dirHandle, permissionHandle: dirHandle, remembered, picked, unverified: true, stamp: null, writtenFiles: new Set(), nameSetting };
    } catch (err) {
        if (gone || errorName(err) === "NotFoundError") {
            await forgetGone();
        }
        throw errorName(err) === "NotFoundError" ? new SaveError(goneMessage(), err, "choose") : locationError(err);
    }
}

// The wiki file remembered from an earlier visit: the file, or the one in the folder, when it can
// be told. Asks nothing.
export async function rememberedWikiFile(wiki: TWWiki, isThisPage: IsThisPage): Promise<FileSystemFileHandle | null> {
    const handle = await readRememberedHandle(wiki);
    if (!handle || handle.kind === "file") {
        return handle as FileSystemFileHandle | null;
    }
    const name = await knownWikiFileName(handle as FileSystemDirectoryHandle, wiki, isThisPage);
    return name ? await (handle as FileSystemDirectoryHandle).getFileHandle(name) : null;
}

export function locationName(location: SaveLocation): string {
    return location.dirHandle ? `${location.dirHandle.name}/${location.fileHandle.name}` : location.fileHandle.name;
}
