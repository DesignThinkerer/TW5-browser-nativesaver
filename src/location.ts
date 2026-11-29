/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/location.js
type: application/javascript
module-type: library

Where saves go: the file or folder the user picks, or the one remembered.

\*/
import { logDebug, SaverStyle, TWWiki, UNIQUE_PLUGIN_ID } from "./config";
import { folderWikiFileName, getWikiFileName, isServedFromFS, pageFileName } from "./page";
import { errorName, notAllowedMessage, SaveError } from "./errors";
import { hasFile } from "./files";
import { getIndexedDBKey, readStoredHandle, storeHandle, tryCreateHandleStore } from "./remembered";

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
        id: UNIQUE_PLUGIN_ID,
        suggestedName: pageFileName() || await getWikiFileName(wiki)
    } as any);
    logDebug("Received file handle: %o", handle)
    return handle;
}

// Asks the user for the folder that holds the wiki file. The picker opens in the folder of
// `startIn` when given (the file chosen before, in one-file mode).
const requestDirectoryHandle = async (wiki: TWWiki, startIn?: FileSystemHandle) => {
    const handle = await window.showDirectoryPicker({
        id: UNIQUE_PLUGIN_ID,
        ...(startIn ? { startIn } : {})
    } as any);
    logDebug("Received directory handle: %o", handle)
    // A wiki opened from disk has its own file somewhere: a folder without it is probably not
    // the one the user meant.
    if (isServedFromFS()) {
        await confirmWikiFileIn(handle, wiki);
    }
    return handle;
}

// Asks before saving the wiki as a new file in a folder that doesn't have it. Declining stops
// the save, like cancelling the picker. Autosaves don't ask: they stop, for a save to ask.
export async function confirmWikiFileIn(dir: FileSystemDirectoryHandle, wiki: TWWiki, interactive = true): Promise<void> {
    const name = await folderWikiFileName(wiki);
    if (await hasFile(dir, name)) {
        return;
    }
    if (!interactive) {
        throw new SaveError(`Not saved: "${dir.name}" has no "${name}".`, undefined, "ask");
    }
    if (!window.confirm(`"${dir.name}" has no "${name}".\n\nSave the wiki there as a new file?`)) {
        throw new SaveError(`Not saved: "${dir.name}" has no "${name}".`, undefined, "cancelled");
    }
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
                    throw new SaveError(`Chrome needs permission to save to "${previousHandle.name}".`, undefined, "allow");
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
                    throw new SaveError(`Chrome needs permission to save to "${previousHandle.name}".`, err, "allow");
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
export const getDirectoryHandle = async (wiki: TWWiki, skipRemembered = false, startIn?: FileSystemHandle, interactive = true) => {
    function isDirectoryHandle(obj: any): obj is FileSystemDirectoryHandle {
        return obj && obj.kind === "directory"
    }

    return getCachedHandle(wiki, {
        requestNew: previous => requestDirectoryHandle(wiki, previous || startIn),
        oldIsValid: isDirectoryHandle,
        kind: "folder"
    }, skipRemembered, interactive);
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
    // The handle the permission was granted on (the folder in versioned-backup mode).
    permissionHandle: FileSystemHandle;
    // What this page knows of the file, for the check before each save:
    // - unverified: a remembered file this page has not written yet. Its first save compares the
    //   file with this page. A file the user just chose is theirs to replace, so it starts false.
    // - stamp: what the file looked like after this page's last write, when that was recorded.
    //   Later saves compare against it, without reading the file.
    unverified: boolean;
    stamp: FileStamp | null;
    // In versioned-backup mode: the files in the folder this page has written, which it may go
    // back to without asking.
    writtenFiles: Set<string>;
    // In versioned-backup mode: the folder in backups/ (also the start of backup names), once known.
    backupFolder?: string;
    // Whether it is stored for the next visits.
    remembered: boolean;
}

// Whether `file`, read from the location, is as this page last wrote it.
export function isOwnWrite(location: SaveLocation, file: File): boolean {
    return !!location.stamp && location.stamp.size === file.size && location.stamp.lastModified === file.lastModified;
}

export function locationName(location: SaveLocation): string {
    return location.dirHandle ? `${location.dirHandle.name}/${location.fileHandle.name}` : location.fileHandle.name;
}
