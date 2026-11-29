/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/saver.js
type: application/javascript
module-type: saver

Main module for saving to a file from a browser. Only Chromium based browsers currently
support the necessary APIs.

\*/
"use strict";
enum SaverCapability {
    Save = "save",
    AutoSave = "autosave"
}

enum SaverStyle {
    SingleFileVersionBackup = "single-file-version-backup",
    SingleFile = "single-file"
}

function constructEnumPredicate<RuntimeT extends string, EnumClass extends {[key: string]: RuntimeT}>(enumClass: EnumClass): (maybeEnum: string) => maybeEnum is EnumClass[keyof EnumClass] {
    const reverseMapping: {[key: string]: boolean} = {};

    for (const enumVal in enumClass) {
        const enumStr = enumClass[enumVal];
        reverseMapping[enumStr] = true;
    }

    function result(maybeEnum: any): maybeEnum is EnumClass[keyof EnumClass] {
        return !!reverseMapping[maybeEnum];
    }

    return result;
}

const isSaverStyle = constructEnumPredicate(SaverStyle);
interface SaverInfo {
    name: string;
    priority: number;
    capabilities: SaverCapability[]
}

type TWSaverCB = (err: string|null, info?: string) => void;

interface TWSaver {
    info: SaverInfo;
    save(text: string, method: SaverCapability, callback: TWSaverCB): boolean;
}

interface Tiddler {
    // Always returns a string, but may be blank.
    getFieldString(field: string): string;
}

interface TWModalManager {
    display(tiddlerTitle: string): void;
}

interface TWWiki {
    getTiddler(name: string): Tiddler|undefined;
    addTiddler(tiddler: any): void;
    deleteTiddler(title: string): void;
}

interface SaverHandler {
    wiki: TWWiki;
}

declare const module: {exports: any};
// TiddlyWiki gives every module its $tw object.
declare const $tw: any;

const PLUGIN_NAME = "slaymaker1907/browser-nativesaver";
const BASE_TIDDLER_PATH = `$:/plugins/${PLUGIN_NAME}`;
const PLUGIN_SETTINGS_DATA = `${BASE_TIDDLER_PATH}/settings-data`
const ENABLE_LOGGING_FIELD = "enable-logging?";
const ENABLE_SAVER_FIELD = "enable-saver?";
const CHECK_CONSISTENCY_FIELD = "check-consistency?";
const SAVER_STYLE_FIELD = "save-style";
const ALLOW_INDEXED_DB_FIELD = "allow-indexedDB?";
const WIKI_FILENAME_FIELD = "wiki-file-name";
const SHOW_WELCOME_MODAL_FIELD = "show-welcome-modal?";
const YES = "yes";
const UNIQUE_PLUGIN_ID = "QqiTNHy4qkN9TtIYbd5i";
// Opened when saving needs the user: to choose the file, allow saving again, or resolve a conflict.
const DIALOG_PAGE = "$:/plugins/slaymaker1907/browser-nativesaver/dialog";
// Not saved with the wiki ($:/temp/); the settings page shows it.
const STATUS_TIDDLER = "$:/temp/plugins/slaymaker1907/browser-nativesaver/status";
const BACKUP_FOLDER_NAME = "backups";
const BACKUPS_TO_KEEP_FIELD = "backups-to-keep";
const DEFAULT_BACKUPS_TO_KEEP = 20;
// The settings list the wiki's backups, each a tiddler under this prefix: its file name, the time
// of its save, its size, and an address that opens it. At most this many, the newest.
const BACKUP_LIST_PREFIX = "$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/";
const MAX_LISTED_BACKUPS = 100;
// How many times the page's web server is asked whether it serves the chosen folder, at most.
const MAX_SERVED_CHECKS = 2;
// How long the server gets to answer about this page.
const SERVER_ANSWER_MS = 3000;
// The settings show them with TiddlyWiki's tree macro, as the sidebar's Explorer shows tiddlers,
// so each is titled by its path from the chosen folder: <prefix>notes/backups/wiki/<file name>.
// The macro keeps a folder closed until the tiddler <this prefix><path of the folder> says "show".
const TREE_STATE_PREFIX = "$:/state/tree/";
const MINUTE_MS = 60 * 1000;
// Backups are named after their wiki and the save time, in UTC:
// notes.2026-11-29T10-15-00-000Z.html. Only these, and those named after the time only as 0.9 to
// 0.12 did, are ever deleted.
const BACKUP_TIME = "\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z";
const TIME_ONLY_BACKUP = new RegExp(`^${BACKUP_TIME}\\.html$`);

// Whether `name` is one of this wiki's backups: `prefix` (the wiki's name), a dot, and the time.
function isOwnBackup(name: string, prefix: string): boolean {
    return name.startsWith(prefix + ".") && TIME_ONLY_BACKUP.test(name.slice(prefix.length + 1));
}

// How many dated backups to keep; 0 keeps all.
function backupsToKeep(wiki: TWWiki): number {
    const value = wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(BACKUPS_TO_KEEP_FIELD).trim();
    const count = Number(value);
    return value !== "" && Number.isInteger(count) && count >= 0 ? count : DEFAULT_BACKUPS_TO_KEEP;
}

// The backup file name for a save at `time`: the wiki's name, then the time in UTC, sortable, and
// valid on every system.
function backupName(time: number, prefix: string): string {
    return `${prefix}.${new Date(time).toISOString().replace(/:/g, "-").replace(".", "-")}.html`;
}

// The time of a dated backup, from its name.
function backupTime(name: string): number {
    const match = /(\d{4}-\d{2}-\d{2})T(\d\d)-(\d\d)-(\d\d)-(\d\d\d)Z\.html$/.exec(name);
    return match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : NaN;
}

// The dated backups in `dir`, the backup folder of the wiki named `prefix`.
async function datedBackups(dir: FileSystemDirectoryHandle, prefix: string): Promise<string[]> {
    const names: string[] = [];
    for await (const [name, handle] of dir.entries()) {
        if (handle.kind === "file" && (isOwnBackup(name, prefix) || TIME_ONLY_BACKUP.test(name))) {
            names.push(name);
        }
    }
    return names;
}

// A file size as file managers show it.
function formatSize(bytes: number): string {
    if (bytes < 1e3) {
        return `${bytes} bytes`;
    }
    if (bytes < 1e6) {
        return `${Math.round(bytes / 1e3)} kB`;
    }
    return bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
}

// The dated backups to delete so that `keep` stay, spread over time. 0 keeps all.
// To get the wiki back as it was at some moment, one takes the newest backup made before it, so
// deleting a backup leaves a gap from the one before it up to the one after it. While there are too
// many, this deletes the backup that leaves the smallest gap compared with the age of the one after
// it. Recent backups stay close together, older ones further apart, and the last save before a
// break stays. The newest and the oldest always stay, except that 1 keeps only the newest.
function backupsToRemove(names: string[], keep: number, now: number): string[] {
    if (keep === 0 || names.length <= keep) {
        return [];
    }
    const oldestFirst = names.map(name => ({ name, time: backupTime(name) })).sort((a, b) => a.time - b.time);
    if (keep === 1) {
        return oldestFirst.slice(0, -1).map(backup => backup.name);
    }
    const kept = oldestFirst.slice();
    while (kept.length > keep) {
        let remove = 1;
        let smallest = Infinity;
        for (let i = 1; i < kept.length - 1; i++) {
            const gap = (kept[i + 1].time - kept[i - 1].time) / Math.max(now - kept[i + 1].time, MINUTE_MS);
            if (gap < smallest) {
                smallest = gap;
                remove = i;
            }
        }
        kept.splice(remove, 1);
    }
    const stay = new Set(kept.map(backup => backup.name));
    return names.filter(name => !stay.has(name));
}

// Moves the backups in `from` that are named after the time only into `to`, each named after the
// wiki: copied first, then removed, so an interruption loses nothing. Other files stay.
async function renameTimeOnlyBackups(from: FileSystemDirectoryHandle, to: FileSystemDirectoryHandle, prefix: string) {
    const timeOnly: [string, FileSystemFileHandle][] = [];
    for await (const [name, handle] of from.entries()) {
        if (handle.kind === "file" && TIME_ONLY_BACKUP.test(name)) {
            timeOnly.push([name, handle as FileSystemFileHandle]);
        }
    }
    for (const [name, handle] of timeOnly) {
        const newName = `${prefix}.${name}`;
        if (!(await hasFile(to, newName))) {
            await writeFile(await to.getFileHandle(newName, { create: true }), await (await handle.getFile()).text());
        }
        await from.removeEntry(name);
    }
    if (timeOnly.length) {
        logDebug("Renamed %o backups after %o", timeOnly.length, prefix);
    }
}

// The folder in backups/ for the wiki file `fileName`: its name without .html, unless another
// wiki in the same folder has that name too (notes.html and notes.htm), then the full name.
async function backupFolderName(dir: FileSystemDirectoryHandle, fileName: string): Promise<string> {
    const stemOf = (name: string) => name.replace(/\.html?$/i, "");
    const stem = stemOf(fileName);
    if (stem === fileName || stem === "") {
        return fileName;
    }
    for await (const [name, handle] of dir.entries()) {
        if (handle.kind === "file" && name.toLowerCase() !== fileName.toLowerCase()
            && /\.html?$/i.test(name) && stemOf(name).toLowerCase() === stem.toLowerCase()) {
            return fileName;
        }
    }
    return stem;
}

let logDebug = console.log;

const setupLogging = (wiki: TWWiki) => {
    try {
        const tiddler = wiki.getTiddler(PLUGIN_SETTINGS_DATA);
        if (!tiddler) {
            return;
        }

        const fieldValue = tiddler.getFieldString(ENABLE_LOGGING_FIELD);
        if (fieldValue === YES) {
            logDebug = console.log;
        } else {
            logDebug = () => {};
        }
    } catch (err) {
        console.error("Could not initialize logging due to error: %o", err);
    }
};

const isEnabled = (wiki: TWWiki) => {
    return wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(ENABLE_SAVER_FIELD) === YES;
};

function getSaverStyle(wiki: TWWiki): SaverStyle {
    try {
        const maybeSaverStyle = wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(SAVER_STYLE_FIELD);
        if (isSaverStyle(maybeSaverStyle)) {
            return maybeSaverStyle;
        } else {
            logDebug("Input saver style [%s] is not recognized, using default of SingleFile.", maybeSaverStyle);
            return SaverStyle.SingleFile;
        }
    } catch(err) {
        console.error("Error checking if versioning is enabled, using single file style.");
        console.error(err);
        return SaverStyle.SingleFile;
    }
};

const isServedFromFS = () => {
    try {
        const protocol = window.location.protocol;
        logDebug("TiddlyWiki location protocol is [%o]", protocol);
        return protocol === "file:";
    } catch (err) {
        logDebug("Error occurred trying to determine protocol for TiddlyWiki: %o", err);
        logDebug("Assuming that it is file:/ to maximimize security");
        return true;
    }
};

function canUseIndexedDB(wiki: TWWiki): boolean {
    return !isServedFromFS() || wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(ALLOW_INDEXED_DB_FIELD) === YES;
}

/**
 * Converts an IDBRequest to an equivalent Promise.
 */
function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => {
            try {
                resolve(request.result);
            } catch (err) {
                // This is possible only on incorrect API usage, but just want to be safe to avoid
                // infinite loops.
                reject(err);
            }
        };

        request.onerror = () => {
            reject(request.error);
        };
    });
}

/**
 * Return a Promise which will resolve when the transaction succeeds or
 * reject when it fails or aborts.
 */
const getTransactionCommitPromise = (transaction: IDBTransaction) => {
    return new Promise<void>((resolve, reject) => {
        let errorSeen = false;
        transaction.oncomplete = () => resolve();
        const errorHandler = () => {
            if (!errorSeen) {
                errorSeen = true;
                reject(transaction.error || "Transaction aborted/failed");
            }
        };
        transaction.onerror = errorHandler;
        transaction.onabort = errorHandler;
    });
};

const DB_VERSION = 1;
const DB_NAME = `FileHandles-${UNIQUE_PLUGIN_ID}`;
const DB_HANDLE_OBJECT_STORE_NAME = "FileHandles";
const CURRENT_FILE_HANDLE_NAME = "CURRENT_FILE_HANDLE";
const IDB_READWRITE = "readwrite";
const IDB_READONLY = "readonly";
const tryCreateHandleStore = async (wiki: TWWiki) => {
    if (!window.indexedDB) {
        const message = "Cannot save file handle across browser sessions because your browser does not support IndexedDB.";
        logDebug(message);
        return Promise.reject(message);
    } else if (!canUseIndexedDB(wiki)) {
        const message = "It is not secure to save sensitive data to IndexedDB when using the file:/ protocol.";
        logDebug(message);
        logDebug("This is a security issue because anything served via file:/ share a single origin in Chromium browsers.");
        logDebug("See https://bugs.chromium.org/p/chromium/issues/detail?id=1202597#c3 for details.")
        return Promise.reject(message);
    }

    logDebug("Browser supports IndexedDB so will attempt to create/retrieve a DB for storing a file handle.");
    return openHandleStore();
};

const openHandleStore = async () => {
    const dbOpenRequest = window.indexedDB.open(DB_NAME, DB_VERSION);

    dbOpenRequest.onupgradeneeded = event => {
        logDebug("Initializing file handle DB since received event %o", event);
        const db = dbOpenRequest.result;

        // Don't specify keyPath or autoIncrement so that keys are stored separately from values which lets
        // us store any kind of value.
        const store = db.createObjectStore(DB_HANDLE_OBJECT_STORE_NAME);

        logDebug("Successfully created store %o/%o", DB_NAME, DB_HANDLE_OBJECT_STORE_NAME);
        return store;
    };

    try {
        const db = await idbRequestToPromise(dbOpenRequest);
        // Never block a version change, or the deletion of the database, while holding a connection.
        db.onversionchange = () => db.close();
        logDebug("Successfully opened database for storing file handles %o.", db)
        return db;
    } catch (err) {
        logDebug("Could not open database for storing file handles: %o", err);
        throw err;
    }
};

// The file name the wiki was opened from, if its address ends with one.
function pageFileName(): string | null {
    try {
        const name = decodeURIComponent(window.location.pathname.split("/").pop() || "");
        return /\.html?$/i.test(name) ? name : null;
    } catch (err) {
        return null;
    }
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

// The wiki file in the folder, in versioned-backup mode: the "Wiki file name" setting, else the
// file this page was opened from, else the name TiddlyWiki gives downloads.
async function folderWikiFileName(wiki: TWWiki): Promise<string> {
    const explicitName = wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(WIKI_FILENAME_FIELD).trim();
    return explicitName || pageFileName() || await getWikiFileName(wiki);
}

async function hasFile(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
    try {
        await dir.getFileHandle(name);
        return true;
    } catch (err) {
        if (errorName(err) === "NotFoundError") {
            return false;
        }
        throw err;
    }
}

// Asks before saving the wiki as a new file in a folder that doesn't have it. Declining stops
// the save, like cancelling the picker. Autosaves don't ask: they stop, for a save to ask.
async function confirmWikiFileIn(dir: FileSystemDirectoryHandle, wiki: TWWiki, interactive = true): Promise<void> {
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

// Whether the web server that sent this page serves `wikiFile`, the wiki file in the chosen
// folder, as a local server run in that folder does. Its answer for this page's address then
// has that file's size and time, which the answer of a website with a copy of its own does not.
// Only this page's headers are asked for, so the server learns nothing new.
async function pageIsServedFrom(wikiFile: File): Promise<boolean> {
    try {
        // A save that finds a conflict waits for the answer, so the request gives up after a
        // while (Chrome 103 and later).
        const signal = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(SERVER_ANSWER_MS) : undefined;
        const response = await window.fetch(window.location.href.split("#")[0], { method: "HEAD", cache: "no-store", signal });
        const size = response.headers.get("content-length");
        // HTTP gives the time to the second.
        const modified = Date.parse(response.headers.get("last-modified") || "");
        return response.ok && size !== null && Number(size) === wikiFile.size && Math.abs(modified - wikiFile.lastModified) < 2000;
    } catch (err) {
        logDebug("Could not ask the server about this page: %o", err);
        return false;
    }
}

// Whether this page is a backup opened in a tab: read from the folder, at a blob: address, or
// from its own file, backups/<wiki>/<wiki>.<time>.html.
function isBackupCopy(): boolean {
    if (window.location.protocol === "blob:") {
        return true;
    }
    try {
        const ownFile = new RegExp(`/${BACKUP_FOLDER_NAME}/([^/]+)/\\1\\.${BACKUP_TIME}\\.html$`);
        return ownFile.test(decodeURIComponent(window.location.pathname));
    } catch (err) {
        return false;
    }
}

// The message when the remembered file or folder `name` no longer exists.
function goneMessage(name?: string): string {
    return name ? `"${name}" was moved or deleted.` : "The wiki file was moved or deleted.";
}

// Whether a folder still exists: listing a moved or deleted folder fails with "not found".
async function folderExists(dir: FileSystemDirectoryHandle): Promise<boolean> {
    try {
        await dir.values().next();
        return true;
    } catch (err) {
        return errorName(err) !== "NotFoundError";
    }
}

// The folder of a wiki opened from disk, as the page's address gives it, or "".
function pageFolder(): string {
    if (!isServedFromFS()) {
        return "";
    }
    try {
        const path = decodeURIComponent(window.location.pathname);
        const folder = path.slice(0, path.lastIndexOf("/")) || "/";
        // file:///C:/Users/... has the path /C:/Users/...
        return /^\/[A-Za-z]:/.test(folder) ? folder.slice(1) : folder;
    } catch (err) {
        return "";
    }
}

const getIndexedDBKey = async () => {
    // Ignore the #fragment: it changes with permalinks and navigation, not with the wiki file.
    const wikiUrl = window.location.href.split("#")[0];
    return CURRENT_FILE_HANDLE_NAME + (await hashToString(wikiUrl));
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

async function readStoredHandle(db: IDBDatabase, storageKey: string): Promise<unknown> {
    try {
        const transaction = db.transaction([DB_HANDLE_OBJECT_STORE_NAME], IDB_READONLY);
        return await idbRequestToPromise(transaction.objectStore(DB_HANDLE_OBJECT_STORE_NAME).get(storageKey));
    } catch (err) {
        logDebug("Could not read the stored file handle: %o", err);
        return undefined;
    }
}

// Forgets the file or folder remembered for this wiki. Other wikis on the same site keep theirs.
// Done whatever "Remember the wiki file between visits" says, since it only removes data.
async function forgetRememberedHandle(): Promise<void> {
    if (!window.indexedDB) {
        return;
    }
    try {
        const storageKey = await getIndexedDBKey();
        const db = await openHandleStore();
        try {
            const transaction = db.transaction([DB_HANDLE_OBJECT_STORE_NAME], IDB_READWRITE);
            transaction.objectStore(DB_HANDLE_OBJECT_STORE_NAME).delete(storageKey);
            await getTransactionCommitPromise(transaction);
            logDebug("Forgot the remembered file or folder");
        } finally {
            db.close();
        }
    } catch (err) {
        logDebug("Could not forget the remembered file or folder: %o", err);
    }
}

// The handle remembered for this wiki, if any, without asking the user for anything.
async function readRememberedHandle(wiki: TWWiki): Promise<FileSystemHandle | null> {
    let db: IDBDatabase;
    try {
        db = await tryCreateHandleStore(wiki);
    } catch (err) {
        return null;
    }
    try {
        const handle = await readStoredHandle(db, await getIndexedDBKey());
        return handle && typeof handle === "object" && "kind" in handle ? handle as FileSystemHandle : null;
    } finally {
        db.close();
    }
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
            const transaction = db.transaction([DB_HANDLE_OBJECT_STORE_NAME], IDB_READWRITE);
            transaction.objectStore(DB_HANDLE_OBJECT_STORE_NAME).put(handle, storageKey);
            await getTransactionCommitPromise(transaction);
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

const getFileHandle = (wiki: TWWiki, skipRemembered = false, interactive = true) => {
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
const getDirectoryHandle = async (wiki: TWWiki, skipRemembered = false, startIn?: FileSystemHandle, interactive = true) => {
    function isDirectoryHandle(obj: any): obj is FileSystemDirectoryHandle {
        return obj && obj.kind === "directory"
    }

    return getCachedHandle(wiki, {
        requestNew: previous => requestDirectoryHandle(wiki, previous || startIn),
        oldIsValid: isDirectoryHandle,
        kind: "folder"
    }, skipRemembered, interactive);
}

// Returns a string hash in hex for easy comparison and printing.
async function hashToString(data: string | BufferSource): Promise<string> {
    let buffer: BufferSource;
    if (typeof data === "string") {
        const encoder = new TextEncoder();
        buffer = encoder.encode(data);
    } else {
        buffer = data;
    }

    // Adapted from example at https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest
    const hashBytes = await window.crypto.subtle.digest("SHA-256", buffer);
    const hashArray = Array.from(new Uint8Array(hashBytes));

    // Two hex digits per byte, or different hashes can produce the same string.
    return hashArray.map(byte => byte.toString(16).padStart(2, "0")).join("");
}

// A file name made from the wiki's title. What file systems refuse in a name is replaced, as
// TiddlyWiki does for tiddler files; a title with nothing left gives TiddlyWiki's download name.
function fileNameFromTitle(title: string): string {
    const name = title.replace(/[<>:"\/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
    return `${name || "tiddlywiki"}.html`;
}

// The wiki's file name when the page's address has none: the "Wiki file name" setting, else the
// name set for TiddlyWiki's save button, else one made from the wiki's title.
async function getWikiFileName(wiki: TWWiki): Promise<string> {
    const explicitName = wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(WIKI_FILENAME_FIELD).trim();
    if (explicitName) {
        return explicitName;
    }
    const wikiButtonFilename = wiki.getTiddler("$:/config/SaveWikiButton/Filename");
    const buttonName = wikiButtonFilename ? wikiButtonFilename.getFieldString("text").trim() : "";
    if (buttonName) {
        return buttonName;
    }
    const siteTitle = wiki.getTiddler("$:/SiteTitle");
    return fileNameFromTitle(siteTitle ? siteTitle.getFieldString("text") : "");
}

// What a failed save needs from the user, if anything:
// - cancelled: nothing, the user chose not to save;
// - choose: a click to choose the file;
// - allow: a click to give Chrome's permission again;
// - conflict: a decision, because the file was changed elsewhere;
// - declined: nothing, the user said no to a question; the save failed, the location stays;
// - ask: a save, to ask a question that an autosave doesn't ask.
type NeedsUser = "cancelled" | "choose" | "allow" | "conflict" | "declined" | "ask";

// An error whose message is written for the user and shown as is.
class SaveError extends Error {
    constructor(message: string, public readonly cause?: unknown, public readonly needs?: NeedsUser, public readonly help?: ConflictHelp) {
        super(message);
        this.name = "SaveError";
    }
}

// For a conflict, what the page is next to the file, which decides what the user is told:
// - reload: reloading the page shows the file's version. The page was opened from that file on
//   disk, or a web server serves it from that file.
// - website: the page is a website's own version of the wiki, and the file holds the version the
//   user saved from it before. To carry on, the user opens the file.
interface ConflictHelp {
    reload: boolean;
    website: boolean;
}

function errorName(err: unknown): string | undefined {
    return err ? (err as { name?: string }).name : undefined;
}

function errorText(err: unknown): string {
    const message = err ? (err as { message?: string }).message : undefined;
    return message || String(err);
}

// Turns an error from choosing the file into one that says what happened and what to do.
function locationError(err: unknown): SaveError {
    if (err instanceof SaveError) {
        return err;
    }
    switch (errorName(err)) {
        case "AbortError":
            return new SaveError("Not saved: no file was chosen.", err, "cancelled");
        case "SecurityError":
            return new SaveError("Choosing where to save the wiki needs a click.", err, "choose");
        default:
            return new SaveError(`Could not open the wiki file: ${errorText(err)}`, err);
    }
}

// The message when the user refused Chrome's permission prompt, or Chrome blocks it.
function notAllowedMessage(name: string): string {
    return `Chrome did not allow saving to "${name}".`;
}

// Makes sure we may write through `handle`. Chrome can revoke access, for example after the tab
// has been in the background for a while; asking again needs a recent click, and autosaves
// don't ask.
async function ensurePermission(handle: FileSystemHandle, interactive: boolean): Promise<void> {
    if ((await handle.queryPermission({ mode: "readwrite" })) === "granted") {
        return;
    }
    if (!interactive) {
        throw new SaveError(`Chrome needs permission to save to "${handle.name}".`, undefined, "allow");
    }

    let status: PermissionState;
    try {
        status = await handle.requestPermission({ mode: "readwrite" });
    } catch (err) {
        if (errorName(err) === "SecurityError") {
            throw new SaveError(`Chrome needs permission to save to "${handle.name}".`, err, "allow");
        }
        throw err;
    }

    if (status !== "granted") {
        throw new SaveError(notAllowedMessage(handle.name), undefined, "allow");
    }
}

// Writes `text` through a temporary file that replaces the original only when complete.
async function writeFile(fileHandle: FileSystemFileHandle, text: string): Promise<void> {
    const writable = await fileHandle.createWritable();
    try {
        await writable.write(text);
    } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
    }
    await writable.close();
}

// Where the saver writes, once chosen.
interface SaveLocation {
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
    // In versioned-backup mode: the folder in backups/ (also the start of backup names), once
    // known, and whether older backups were moved or renamed in this session.
    backupFolder?: string;
    backupsMoved?: boolean;
    // Whether it is stored for the next visits.
    remembered: boolean;
}

// What the settings page and the dialog show about saving. Field values are strings, as in
// any tiddler. "state" is what the user sees first:
// - ready: saves go to the file; choose: no file yet; allow: Chrome needs permission again;
// - conflict: the file was changed elsewhere; error: the last save failed;
// - unsupported: this browser cannot save files.
// Whether the plugin is turned off is read from its settings instead.
type SaverState = "" | "ready" | "choose" | "allow" | "conflict" | "error" | "unsupported" | "copy";

interface SaverStatus {
    state: SaverState;
    file: string;
    remembered: "yes" | "no";
    permission: string; // "granted", "prompt", "denied", or "" when unknown
    "last-saved": string; // TiddlyWiki date (UTC), or ""
    error: string;
    "opened-from": "" | "disk" | "web";
    "suggested-name": string;
    // The file this page was opened from, from its address, or "" when it has no file name.
    "page-file": string;
    // The folder of a wiki opened from disk, from the page's address, or "".
    "page-folder": string;
    // For a conflict, from ConflictHelp: "yes" when reloading this page shows the file's version.
    "can-reload": "" | "yes" | "no";
    // For a conflict, from ConflictHelp: "yes" when this page is a website's version of the wiki
    // and the file holds the version the user saved.
    "website-version": "" | "yes";
    // Where the listed backups are, as "folder/backups/wiki", or "" while none are listed, and
    // how many older ones the list leaves out, or "".
    "backup-folder": string;
    "backups-more": string;
}

const EMPTY_STATUS: SaverStatus = {
    state: "", file: "", remembered: "no", permission: "", "last-saved": "", error: "", "opened-from": "", "suggested-name": "", "page-file": "", "page-folder": "", "can-reload": "", "website-version": "", "backup-folder": "", "backups-more": ""
};

function writeStatus(wiki: TWWiki, status: SaverStatus) {
    try {
        wiki.addTiddler({ title: STATUS_TIDDLER, ...status });
    } catch (err) {
        logDebug("Could not update the status tiddler: %o", err);
    }
}

// A date in TiddlyWiki's format: YYYYMMDDHHMMSSmmm, in UTC.
function tiddlyWikiDate(date: Date): string {
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
        + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}${pad(date.getUTCMilliseconds(), 3)}`;
}

function locationName(location: SaveLocation): string {
    return location.dirHandle ? `${location.dirHandle.name}/${location.fileHandle.name}` : location.fileHandle.name;
}

// The size and modification time of the wiki file right after this tab wrote it.
interface FileStamp {
    lastModified: number;
    size: number;
}

// Leeway for file times that are rounded or come from a slightly different clock.
const CLOCK_TOLERANCE_MS = 2000;

// Every save of the wiki carries a revision mark at the top of its <head>:
//     <meta name="tw-nativesaver-revision" content="20261129101500000">
// TiddlyWiki writes it, from the plugin's revision-mark tiddler (tagged
// $:/tags/RawMarkupWikified/TopHead), with the time of the save; the saver only reads it, except
// on TiddlyWiki 5.2.1, which leaves that tiddler out (see coreLeavesOutRawMarkup). A page
// opened from that file carries the same mark. Before the first save to a remembered file, the
// mark at the start of the file is compared with the page's own: if they differ, the file has
// changes that this page doesn't have (saved from another tab, or the page is an older copy,
// such as a demo served by a website). Only the start of the file is read.
const REVISION_META = "tw-nativesaver-revision";
const REVISION_PATTERN = /<meta name="tw-nativesaver-revision" content="([^"]*)">/;
// How much of the file is read to find the mark; TiddlyWiki writes it near the top of <head>.
const REVISION_SEARCH_BYTES = 64 * 1024;

// The revision mark in the text of a save, or null if it has none.
function textRevision(text: string): string | null {
    const match = REVISION_PATTERN.exec(text.slice(0, REVISION_SEARCH_BYTES));
    return match ? match[1] : null;
}

// The revision mark of the page that was opened, or null if it has none.
function pageRevision(): string | null {
    const meta = window.document && window.document.querySelector(`meta[name="${REVISION_META}"]`);
    return meta ? meta.getAttribute("content") : null;
}

// The revision mark at the start of a file, or null if it has none.
async function fileRevision(file: File): Promise<string | null> {
    const match = REVISION_PATTERN.exec(await file.slice(0, REVISION_SEARCH_BYTES).text());
    return match ? match[1] : null;
}

// The message when the file's mark differs from the page's, or null when they match. Without a
// mark on either side, nothing can be told: the time-based check decides.
function revisionConflict(name: string, saved: string | null, page: string | null): string | null {
    if ((saved === null && page === null) || saved === page) {
        return null;
    }
    logDebug("The file has revision %o, this page %o", saved, page);
    return `"${name}" has changes this page doesn't have, saved from another tab or copy.`;
}

// Whether reloading this page opens the file `name`: the page was opened from disk, from a file
// with that name. The folder cannot be told (Chrome only gives the file's name), so this is a
// best guess; if it is wrong, the conflict simply shows again when the page opens.
function reloadOpensFile(name: string): boolean {
    return isServedFromFS() && (pageFileName() || "").toLowerCase() === name.toLowerCase();
}

// TiddlyWiki 5.2.1 leaves raw markup tiddlers out of saves (its save template misses an
// enlist[], fixed in 5.2.2), so the revision-mark tiddler is not written there.
function coreLeavesOutRawMarkup(): boolean {
    const tw = (window as any).$tw;
    return !!(tw && tw.version && tw.utils && tw.utils.compareVersions && tw.utils.compareVersions(tw.version, "5.2.2") < 0);
}

// The time now, as the revision-mark tiddler writes it: [UTC]YYYY0MM0DD0hh0mm0ss0XXX.
function revisionNow(): string {
    const now = new Date();
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`
        + `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}${pad(now.getUTCMilliseconds(), 3)}`;
}

// `text` with a revision mark where the revision-mark tiddler would have put it: at the top of
// <head>, after the charset declaration. Text without <head> is left as it is.
function withRevision(text: string, revision: string): string {
    const start = text.slice(0, 4096);
    const head = /<head(\s[^>]*)?>\r?\n/i.exec(start);
    if (!head) {
        return text;
    }
    let at = head.index + head[0].length;
    const charset = /<meta[^>]*charset[^>]*>\r?\n/i.exec(start.slice(at));
    if (charset && at + charset.index + charset[0].length <= 1024) {
        at += charset.index + charset[0].length;
    }
    return text.slice(0, at) + `<meta name="${REVISION_META}" content="${revision}">\n` + text.slice(at);
}

// TiddlyWiki's modal is a plain overlay. This gives the plugin's dialog, just opened, what a native
// modal dialog has: it is announced as a dialog, by its title; the focus moves into it and Tab
// keeps it there; Esc closes it; and the focus then goes back to where it was.
let dialogTitles = 0;
function makeDialogAccessible() {
    const document = window.document;
    if (!document || typeof document.querySelectorAll !== "function") {
        return;
    }
    const content = Array.from(document.querySelectorAll(".tc-modal-wrapper .tc-nativesaver-dialog")).pop();
    const wrapper = content && content.closest(".tc-modal-wrapper");
    const modal = wrapper && wrapper.querySelector(".tc-modal");
    const backdrop = wrapper && wrapper.querySelector<HTMLElement>(".tc-modal-backdrop");
    if (!wrapper || !modal || !backdrop) {
        return;
    }

    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const title = modal.querySelector(".tc-modal-header h3");
    if (title) {
        title.id = title.id || `tc-nativesaver-dialog-title-${++dialogTitles}`;
        modal.setAttribute("aria-labelledby", title.id);
    }

    const focusable = () => Array.from(modal.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea"))
        .filter(element => !(element as HTMLButtonElement).disabled && element.getClientRects().length > 0);
    // The first action is the one to take or, for a file changed elsewhere, the one that loses
    // nothing. The modal slides in from above the window: don't scroll to it.
    const previous = document.activeElement as HTMLElement | null;
    const first = modal.querySelector<HTMLElement>(".tc-nativesaver-actions button") || focusable()[0];
    if (first) {
        first.focus({ preventScroll: true });
    }

    let closing = false;
    const onKeyDown = (event: KeyboardEvent) => {
        if (!wrapper.isConnected) {
            stop();
        } else if (event.key === "Escape") {
            // The footer's button closes the modal: "Not now" or "Close".
            const close = wrapper.querySelector<HTMLElement>(".tc-modal-footer button");
            if (close) {
                event.preventDefault();
                event.stopPropagation();
                close.click();
            }
        } else if (event.key === "Tab") {
            const items = focusable();
            const at = items.indexOf(document.activeElement as HTMLElement);
            const wrapTo = event.shiftKey ? (at <= 0 ? items.length - 1 : -1) : (at === -1 || at === items.length - 1 ? 0 : -1);
            if (items.length && wrapTo !== -1) {
                event.preventDefault();
                items[wrapTo].focus();
            }
        }
    };
    // While the modal slides away, its buttons do nothing more: a second click, or a key held
    // down, would close it twice.
    const onClick = (event: Event) => {
        if (closing) {
            event.preventDefault();
            event.stopPropagation();
        }
    };
    // TiddlyWiki fades the backdrop out when the modal closes, however it was closed.
    const observer = new MutationObserver(() => {
        if (!closing && backdrop.style.opacity === "0") {
            closing = true;
            stop();
            if (previous && previous !== document.body && previous.isConnected && typeof previous.focus === "function") {
                previous.focus({ preventScroll: true });
            }
        }
    });
    const stop = () => {
        document.removeEventListener("keydown", onKeyDown, true);
        observer.disconnect();
    };
    document.addEventListener("keydown", onKeyDown, true);
    wrapper.addEventListener("click", onClick, true);
    observer.observe(backdrop, { attributes: true, attributeFilter: ["style"] });
}

class FileSystemSaver implements TWSaver {
    public info: SaverInfo = {
        name: PLUGIN_NAME,
        priority: 100000,
        capabilities: [SaverCapability.Save, SaverCapability.AutoSave]
    };
    // Where saves go, with what this page knows of the file there. Null until it is found or
    // chosen, and again once it is forgotten or gone.
    private location: SaveLocation | null = null;
    // When this page was opened, and the revision of its content (the opened page's mark, then
    // each save's): a remembered file is compared with these before its first save.
    private pageOpenedAt: number;
    private revision: string | null;
    // Time used for the last backup name; names only ever increase within a session.
    private lastBackupTime = 0;
    // Saves run one after another, never interleaved.
    private queue: Promise<void> = Promise.resolve();
    private status: SaverStatus = { ...EMPTY_STATUS };
    // Settles once the startup check (status and dialog) is done.
    public ready: Promise<void> = Promise.resolve();
    // Set by "Replace": the next save skips the check before saving, once.
    private overwriteNext = false;
    // Set when the remembered file or folder must not be used: after "Forget the file", or when
    // it no longer exists. Saves ask for one, without trying it again, until one is chosen.
    private askForLocation = false;
    // Set once a save has finished or a file was chosen, after which that outcome, not the
    // startup check, is shown.
    private saveSettled = false;
    // The situation the dialog was last shown for, until a save succeeds.
    private dialogShownFor: string | null = null;
    // The backups listed in the settings: for the tiddler of each, its size and the address that
    // opens it, to release when it leaves the list. `listRun` tells a listing under way that it
    // is outdated.
    private listedBackups = new Map<string, { url: string, size: string }>();
    private listRun = 0;
    // For a wiki from a web server: whether the server serves the chosen folder, so that backups
    // have an address of their own, and how many times it was asked.
    private folderServed = false;
    private servedChecks = 0;
    // For a conflict on a page from a web server: whether the server serves the wiki file, and
    // what the file looked like when it was asked.
    private servedFile: { stamp: string, served: boolean } | null = null;

    constructor(private wiki: TWWiki) {
        this.pageOpenedAt = (window.performance && window.performance.timeOrigin) || Date.now();
        this.revision = pageRevision();
        setupLogging(wiki);
        logDebug("Constructing a FileSystemSaver");
    }

    // Returns where to save for the current save style, asking the user if needed.
    // Nothing is cached on failure, so the next save asks again.
    async getLocation(interactive = true): Promise<SaveLocation> {
        const style = getSaverStyle(this.wiki);
        const startIn = this.fileOfOtherStyle(style);
        if (startIn) {
            logDebug("Save style changed to %o, choosing a new location.", style);
            this.location = null;
            this.clearBackupList();
        }
        if (this.location) {
            return this.location;
        }
        const location = await this.findLocation(style, this.askForLocation, startIn, interactive);
        this.useLocation(location);
        return location;
    }

    // The file in use when it was chosen for another save style than `style`: the picker for the
    // new style opens next to it.
    private fileOfOtherStyle(style: SaverStyle): FileSystemHandle | undefined {
        return this.location && this.location.style !== style ? this.location.fileHandle : undefined;
    }

    // For "Choose the wiki folder": the file to open the folder picker next to, in use or
    // remembered from one-file mode. The file picker opens where it was last used by itself.
    private async fileToStartIn(style: SaverStyle): Promise<FileSystemHandle | undefined> {
        const inUse = this.fileOfOtherStyle(style);
        if (inUse || style === SaverStyle.SingleFile) {
            return inUse;
        }
        try {
            const remembered = await readRememberedHandle(this.wiki);
            return remembered && remembered.kind === "file" ? remembered : undefined;
        } catch (err) {
            return undefined;
        }
    }

    // Saves go to `location` from now on.
    private useLocation(location: SaveLocation) {
        // A remembered location keeps the list made when the wiki opened; one just chosen may be
        // another folder.
        if (!location.unverified) {
            this.clearBackupList();
        }
        this.location = location;
        this.askForLocation = false;
        this.updateStatus({ file: locationName(location), remembered: location.remembered ? "yes" : "no" });
    }

    // The location remembered for `style`, or, with `skipRemembered` or none remembered, one the
    // user chooses.
    private async findLocation(style: SaverStyle, skipRemembered: boolean, startIn: FileSystemHandle | undefined, interactive: boolean): Promise<SaveLocation> {
        // Whether the remembered folder turned out to be gone. An autosave that stops because
        // nothing is chosen yet also needs a choice, but must not forget what is remembered.
        let gone = false;
        try {
            if (style === SaverStyle.SingleFile) {
                const { handle: fileHandle, picked, remembered } = await getFileHandle(this.wiki, skipRemembered, interactive);
                return { style, fileHandle, permissionHandle: fileHandle, remembered, unverified: !picked, stamp: null, writtenFiles: new Set() };
            }
            const { handle: dirHandle, picked, remembered } = await getDirectoryHandle(this.wiki, skipRemembered, startIn, interactive);
            if (!picked) {
                if (!(await folderExists(dirHandle))) {
                    gone = true;
                    throw new SaveError(goneMessage(dirHandle.name), undefined, "choose");
                }
                // A remembered folder that no longer has the file: ask, as for a new pick.
                await confirmWikiFileIn(dirHandle, this.wiki, interactive);
            }
            const wikiFileName = await folderWikiFileName(this.wiki);
            logDebug("Filename of wiki is: %o", wikiFileName);
            const fileHandle = await dirHandle.getFileHandle(wikiFileName, { create: true });
            return { style, fileHandle, dirHandle, permissionHandle: dirHandle, remembered, unverified: !picked, stamp: null, writtenFiles: new Set() };
        } catch (err) {
            if (gone || errorName(err) === "NotFoundError") {
                await this.forgetGone();
            }
            throw errorName(err) === "NotFoundError" ? new SaveError(goneMessage(), err, "choose") : locationError(err);
        }
    }

    // The remembered file or folder no longer exists: saves ask for a new one, and it is forgotten
    // so that the next visit doesn't say so again.
    private async forgetGone() {
        this.askForLocation = true;
        this.clearBackupList();
        await forgetRememberedHandle();
    }

    shouldCheckConsistency() {
        // On unless explicitly turned off, matching the checkbox default.
        return this.wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(CHECK_CONSISTENCY_FIELD) !== "no";
    }

    // Refuses to save over a file that someone else changed: since this tab's last write, or,
    // for the first save of a remembered file, since this page was opened. A file just chosen
    // in the picker is not checked: the user picked it to be overwritten. A file with the same
    // revision mark as this page holds what this page has, even if something rewrote it, such as
    // a sync tool.
    async checkConsistency(location: SaveLocation) {
        const file = await location.fileHandle.getFile();
        // An empty file, such as one created for this save, has no changes to lose.
        if (file.size === 0) {
            logDebug("The wiki file is empty, so saving is safe");
            return;
        }
        if (location.stamp) {
            // Another size is another content, whatever the mark says: a text editor or a script
            // leaves the mark as it was. With the same size and this page's mark, only the time
            // changed, as when a sync tool rewrites the file.
            const sameSize = file.size === location.stamp.size;
            const sameTime = file.lastModified === location.stamp.lastModified;
            if (!sameSize || (!sameTime && !(await this.hasSameRevision(file)))) {
                logDebug("Expected file stamp %o but found %o", location.stamp, { lastModified: file.lastModified, size: file.size });
                // This page has saved changes of its own, so it is not just the website's version.
                throw new SaveError(`"${location.fileHandle.name}" was changed elsewhere since this tab last saved it.`, undefined, "conflict",
                    await this.conflictHelp(file, location.fileHandle.name, false));
            }
        } else if (location.unverified) {
            const saved = await fileRevision(file);
            if (saved !== null && saved === this.revision) {
                logDebug("The wiki file has this page's revision, so saving is safe");
                return;
            }
            const conflict = revisionConflict(location.fileHandle.name, saved, this.revision);
            if (conflict) {
                throw new SaveError(conflict, undefined, "conflict", await this.conflictHelp(file, location.fileHandle.name, true));
            }
            if (file.lastModified > this.pageOpenedAt + CLOCK_TOLERANCE_MS) {
                logDebug("File modified at %o, page opened at %o", file.lastModified, this.pageOpenedAt);
                throw new SaveError(`"${location.fileHandle.name}" was changed after this page was opened.`, undefined, "conflict",
                    await this.conflictHelp(file, location.fileHandle.name, true));
            }
        }
        logDebug("The wiki file is as expected, so saving is safe");
    }

    // What a conflict over `file`, named `name`, means for this page (see ConflictHelp). `fresh`:
    // the page has not saved to the file, so it may be the website's version of a wiki whose
    // saved version is the file. The server is asked once for each state of the file.
    private async conflictHelp(file: File, name: string, fresh: boolean): Promise<ConflictHelp> {
        if (reloadOpensFile(name)) {
            return { reload: true, website: false };
        }
        if (!/^https?:$/.test(window.location.protocol)) {
            return { reload: false, website: false };
        }
        const stamp = `${file.size} ${file.lastModified}`;
        if (!this.servedFile || this.servedFile.stamp !== stamp) {
            this.servedFile = { stamp, served: await pageIsServedFrom(file) };
        }
        return { reload: this.servedFile.served, website: fresh && !this.servedFile.served };
    }

    // Whether `file` has the revision mark of this page's content.
    private async hasSameRevision(file: File): Promise<boolean> {
        const saved = await fileRevision(file);
        return saved !== null && saved === this.revision;
    }

    // In versioned-backup mode, follows a change of "Wiki file name" made while the page is open:
    // the next save goes to the new file. Asks before replacing a file this page has not written;
    // autosaves stop instead, for a save to ask.
    private async followWikiFileName(location: SaveLocation, interactive: boolean): Promise<SaveLocation> {
        if (location.style !== SaverStyle.SingleFileVersionBackup) {
            return location;
        }
        const name = await folderWikiFileName(this.wiki);
        if (name === location.fileHandle.name) {
            return location;
        }
        const dir = location.dirHandle!;
        if (!location.writtenFiles.has(name) && await hasFile(dir, name)) {
            if (!interactive) {
                throw new SaveError(`Not saved: "${dir.name}" already has "${name}".`, undefined, "ask");
            }
            if (!window.confirm(`"${dir.name}" already has "${name}".\n\nReplace it with this wiki?`)) {
                throw new SaveError(`Not saved: "${dir.name}" already has "${name}".`, undefined, "declined");
            }
        }
        logDebug("Wiki file name changed to %o", name);
        const fileHandle = await dir.getFileHandle(name, { create: true });
        // Named by the user, so not checked against this page, or against what it last wrote to
        // the previous file.
        this.location = { ...location, fileHandle, unverified: false, stamp: null, backupFolder: undefined, backupsMoved: false };
        this.updateStatus({ file: locationName(this.location) });
        return this.location;
    }

    private updateStatus(changes: Partial<SaverStatus>) {
        this.status = { ...this.status, ...changes };
        writeStatus(this.wiki, this.status);
    }

    // What the dialog is about: the state and the file.
    private situation(): string {
        return `${this.status.state}\n${this.status.file}`;
    }

    // Opens the dialog, unless it is already open. A dialog closed by a click stays on screen
    // while it animates away: if a save fails meanwhile, try again once it has gone.
    private showDialog(retry = true) {
        this.dialogShownFor = this.situation();
        if (window.document && window.document.querySelector(".tc-nativesaver-dialog")) {
            if (retry) {
                const state = this.status.state;
                window.setTimeout(() => {
                    if (this.status.state === state) {
                        this.showDialog(false);
                    }
                }, $tw.utils.getAnimationDuration() + 50);
            }
            return;
        }
        logDebug("Showing the dialog for state %o", this.status.state);
        ($tw.modal as TWModalManager).display(DIALOG_PAGE);
        try {
            makeDialogAccessible();
        } catch (err) {
            logDebug("Could not set up the dialog for the keyboard: %o", err);
        }
    }

    // Starts a save, as the save button does.
    private saveNow() {
        $tw.rootWidget.dispatchEvent({ type: "tm-save-wiki" });
    }

    // The buttons in the settings and the dialog send these messages. Like TiddlyWiki's own,
    // they are heard at the root widget, which every message reaches, from the page or a modal.
    private listenToButtons() {
        const actions: {[message: string]: () => unknown} = {
            "ns-choose-file": () => this.chooseFile(),
            "ns-allow-access": () => this.allowAccess(),
            "ns-overwrite": () => this.overwrite(),
            "ns-forget-file": () => this.reset()
        };
        for (const [message, action] of Object.entries(actions)) {
            $tw.rootWidget.addEventListener(message, () => {
                // Choosing a file and allowing access wait for the user's answer.
                Promise.resolve(action()).catch(err => console.error("browser-nativesaver:", err));
                return false;
            });
        }
    }

    // "Allow saving": asks Chrome for permission, then saves. Asked now, not during the save:
    // Chrome only opens its prompt, like the pickers, within a few seconds of a click, and
    // rendering a big or password-protected wiki for the save can take longer than that.
    async allowAccess() {
        try {
            const handle = this.location ? this.location.permissionHandle : await readRememberedHandle(this.wiki);
            if (handle && (await handle.queryPermission({ mode: "readwrite" })) !== "granted") {
                const permission = await handle.requestPermission({ mode: "readwrite" });
                if (permission !== "granted") {
                    // The user has just answered Chrome: the status says so, without a dialog.
                    this.saveSettled = true;
                    this.updateStatus({ state: "allow", permission, error: notAllowedMessage(handle.name), "can-reload": "", "website-version": "" });
                    return;
                }
            }
        } catch (err) {
            // The save asks again, and reports what is wrong.
            logDebug("Could not ask for permission: %o", err);
        }
        this.saveNow();
    }

    // "Choose the wiki file", "Choose a different file": asks for it, even if one is remembered,
    // then saves. Asked now, not during the save, for the same reason as in allowAccess.
    async chooseFile() {
        const style = getSaverStyle(this.wiki);
        let location: SaveLocation;
        try {
            location = await this.findLocation(style, true, await this.fileToStartIn(style), true);
        } catch (err) {
            // Cancelling leaves the file in use as it is. Anything else is shown; TiddlyWiki is
            // not saving, so its alert has to be replaced by the dialog.
            const cancelled = err instanceof SaveError && err.needs === "cancelled";
            if (!(cancelled && this.location) && this.reportFailure(err, true) !== null) {
                this.showDialog();
            }
            return;
        }
        // A save under way ends in the file it started with. From here on the status shows what
        // was chosen, not what the startup check finds.
        this.queue = this.queue.then(() => this.useLocation(location));
        await this.queue;
        this.saveSettled = true;
        this.saveNow();
    }

    // "Replace": the next save skips the consistency check once.
    overwrite() {
        this.overwriteNext = true;
        this.saveNow();
    }

    // Settles when the saves started so far are over.
    idle(): Promise<void> {
        return this.queue;
    }

    private async refreshPermission() {
        if (!this.location) {
            return;
        }
        try {
            this.updateStatus({ permission: await this.location.permissionHandle.queryPermission({ mode: "readwrite" }) });
        } catch (err) {
            logDebug("Could not query permission: %o", err);
        }
    }

    // On opening the wiki: show whether a file is remembered and whether Chrome will ask for
    // permission, and show the dialog only when the first save will need a click.
    async startup() {
        // Let TiddlyWiki finish starting up: its root widget and modal manager come after the savers.
        await new Promise(resolve => window.setTimeout(resolve, 0));
        this.listenToButtons();
        let state: SaverState = "choose";
        // The remembered folder, when its backups can be listed right away.
        let backupsIn: FileSystemDirectoryHandle | null = null;
        try {
            const where: Partial<SaverStatus> = {
                "opened-from": isServedFromFS() ? "disk" : "web",
                "page-file": pageFileName() || "",
                "page-folder": pageFolder(),
                "suggested-name": pageFileName() || await getWikiFileName(this.wiki)
            };
            this.updateStatus(this.saveSettled ? where : { ...where, state });
            const style = getSaverStyle(this.wiki);
            const handle = await readRememberedHandle(this.wiki);
            const expectedKind = style === SaverStyle.SingleFile ? "file" : "directory";
            if (handle && handle.kind === expectedKind) {
                const permission = await handle.queryPermission({ mode: "readwrite" });
                const file = style === SaverStyle.SingleFile ? handle.name : `${handle.name}/${await folderWikiFileName(this.wiki)}`;
                state = permission === "granted" ? "ready" : "allow";
                // With access already allowed, tell now if the file is gone, or has changes this
                // page doesn't. Once a save is under way in this page, its own checks decide.
                const checkNow = state === "ready" && !this.location && !this.saveSettled;
                const gone = checkNow && !(await this.stillThere(handle, style));
                if (checkNow && !gone && style === SaverStyle.SingleFileVersionBackup) {
                    backupsIn = handle as FileSystemDirectoryHandle;
                }
                const conflict = checkNow && !gone && this.shouldCheckConsistency() ? await this.openingConflict(handle, style) : null;
                if (conflict) {
                    state = "conflict";
                }
                if (gone) {
                    state = "choose";
                    await this.forgetGone();
                    if (!this.saveSettled) {
                        this.updateStatus({ state, file: "", remembered: "no", permission, error: goneMessage(handle.name) });
                    }
                } else if (!this.saveSettled) {
                    // A save may have finished meanwhile; its outcome is more recent.
                    this.updateStatus({
                        state, file, remembered: "yes", permission,
                        ...(conflict ? { error: conflict.message, "can-reload": conflict.help.reload ? "yes" : "no", "website-version": conflict.help.website ? "yes" : "" } : {})
                    });
                }
            }
        } catch (err) {
            logDebug("Could not check the remembered file: %o", err);
        }

        const showDialog = this.wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(SHOW_WELCOME_MODAL_FIELD) === YES;
        if (showDialog && isEnabled(this.wiki) && state !== "ready" && !this.saveSettled) {
            this.showDialog();
        }
        if (backupsIn && isEnabled(this.wiki)) {
            await this.listRememberedBackups(backupsIn);
        }
    }

    // On opening the wiki: lists the backups in the remembered folder, creating nothing there.
    private async listRememberedBackups(dir: FileSystemDirectoryHandle) {
        try {
            const wikiFileName = await folderWikiFileName(this.wiki);
            const folder = await backupFolderName(dir, wikiFileName);
            const backups = await (await dir.getDirectoryHandle(BACKUP_FOLDER_NAME)).getDirectoryHandle(folder);
            await this.listBackups(dir, backups, folder, wikiFileName);
        } catch (err) {
            logDebug("No backups to list yet: %o", err);
        }
    }

    // Lists the wiki's backups for the settings: the newest, each with the time of its save, its
    // size and an address that opens it in a tab. A backup never changes, so those already listed
    // are not read again. `top` is the chosen folder, with the wiki file `wikiFileName`, and
    // `dir` the folder of the wiki's backups in it, backups/<prefix>.
    private async listBackups(top: FileSystemDirectoryHandle, dir: FileSystemDirectoryHandle, prefix: string, wikiFileName: string) {
        const run = ++this.listRun;
        const folder = `${top.name}/${BACKUP_FOLDER_NAME}/${prefix}`;
        const address = await this.backupsAddress(top, prefix, wikiFileName);
        const all = (await datedBackups(dir, prefix)).sort((a, b) => backupTime(b) - backupTime(a));
        const names = all.slice(0, MAX_LISTED_BACKUPS);
        const titleOf = (name: string) => `${BACKUP_LIST_PREFIX}${folder}/${name}`;
        const shown = new Set(names.map(titleOf));
        const files = new Map<string, File>();
        for (const name of names) {
            if (!this.listedBackups.has(titleOf(name))) {
                files.set(name, await (await dir.getFileHandle(name)).getFile());
            }
        }
        if (run !== this.listRun) {
            return; // a later listing, or another folder, came meanwhile
        }
        this.unlistBackups(title => !shown.has(title));
        for (const name of names) {
            const title = titleOf(name);
            const listed = this.listedBackups.get(title);
            const file = files.get(name);
            const size = listed ? listed.size : formatSize(file!.size);
            // The backup's own address when it has one, also for a backup listed before that was
            // known. Otherwise one made from the file, which lasts as long as this page, so that
            // a tab opened from it can be reloaded.
            let url = listed ? listed.url : "";
            if (address !== null) {
                if (url.startsWith("blob:")) {
                    window.URL.revokeObjectURL(url);
                }
                url = address + encodeURIComponent(name);
            } else if (!url) {
                url = window.URL.createObjectURL(file!);
            }
            if (!listed || listed.url !== url) {
                this.listedBackups.set(title, { url, size });
                this.wiki.addTiddler({ title, name, saved: tiddlyWikiDate(new Date(backupTime(name))), size, url });
            }
        }
        this.openTreeFolders(folder);
        this.updateStatus({ "backup-folder": folder, "backups-more": all.length > names.length ? String(all.length - names.length) : "" });
    }

    // Where the wiki's backups are from this page, as a relative address, or null. They have one
    // when the page is the wiki file `wikiFileName` in `top`, the chosen folder, since the folder
    // is then the page's own:
    // - for a wiki opened from disk, when the page's file name is in the folder;
    // - for a wiki from a web server, when the server serves the folder.
    // A backup then opens as the file it is, and the tab shows where it is. A wiki from a website
    // has no such address: there a backup is read from the folder instead.
    private async backupsAddress(top: FileSystemDirectoryHandle, prefix: string, wikiFileName: string): Promise<string | null> {
        const address = `${BACKUP_FOLDER_NAME}/${encodeURIComponent(prefix)}/`;
        if (isServedFromFS()) {
            const pageFile = pageFileName();
            return pageFile && await hasFile(top, pageFile) ? address : null;
        }
        if (!/^https?:$/.test(window.location.protocol)) {
            return null;
        }
        if (!this.folderServed && this.servedChecks < MAX_SERVED_CHECKS) {
            try {
                const wikiFile = await (await top.getFileHandle(wikiFileName)).getFile();
                // A file just created has nothing to compare yet.
                if (wikiFile.size > 0) {
                    this.servedChecks++;
                    this.folderServed = await pageIsServedFrom(wikiFile);
                }
            } catch (err) {
                logDebug("Could not read the wiki file to compare: %o", err);
            }
        }
        return this.folderServed ? address : null;
    }

    // In the tree, opens the folders from the chosen one down to the backups, so that the files
    // show. A folder the user has opened or closed before is left as they left it.
    private openTreeFolders(folder: string) {
        let path = BACKUP_LIST_PREFIX;
        for (const part of folder.split("/")) {
            path += `${part}/`;
            if (!this.wiki.getTiddler(TREE_STATE_PREFIX + path)) {
                this.wiki.addTiddler({ title: TREE_STATE_PREFIX + path, text: "show" });
            }
        }
    }

    // Takes off the list the backups, by tiddler title, that `leaving` selects, and releases
    // their addresses.
    private unlistBackups(leaving: (title: string) => boolean) {
        for (const [title, { url }] of [...this.listedBackups]) {
            if (leaving(title)) {
                if (url.startsWith("blob:")) {
                    window.URL.revokeObjectURL(url);
                }
                this.wiki.deleteTiddler(title);
                this.listedBackups.delete(title);
            }
        }
    }

    // Empties the list: the folder is forgotten, gone, or about to change.
    private clearBackupList() {
        this.listRun++;
        this.unlistBackups(() => true);
        this.folderServed = false;
        this.servedChecks = 0;
        this.updateStatus({ "backup-folder": "", "backups-more": "" });
    }

    // On opening the wiki: whether the remembered file, or folder, still exists. Any other failure
    // leaves it to the first save.
    private async stillThere(handle: FileSystemHandle, style: SaverStyle): Promise<boolean> {
        if (style !== SaverStyle.SingleFile) {
            return folderExists(handle as FileSystemDirectoryHandle);
        }
        try {
            await (handle as FileSystemFileHandle).getFile();
            return true;
        } catch (err) {
            return errorName(err) !== "NotFoundError";
        }
    }

    // On opening the wiki: the conflict message, and what it means for this page, if the
    // remembered file has changes that this page doesn't have, or null. Any failure leaves it to the check before the first save.
    private async openingConflict(handle: FileSystemHandle, style: SaverStyle): Promise<{ message: string, help: ConflictHelp } | null> {
        try {
            const fileHandle = style === SaverStyle.SingleFile
                ? handle as FileSystemFileHandle
                : await (handle as FileSystemDirectoryHandle).getFileHandle(await folderWikiFileName(this.wiki));
            const file = await fileHandle.getFile();
            // An empty file has no changes to lose.
            const message = file.size === 0 ? null : revisionConflict(fileHandle.name, await fileRevision(file), this.revision);
            return message ? { message, help: await this.conflictHelp(file, fileHandle.name, true) } : null;
        } catch (err) {
            logDebug("Could not check the remembered file's revision: %o", err);
            return null;
        }
    }

    async saveBackup(location: SaveLocation, text: string) {
        const backupDir = await location.dirHandle!.getDirectoryHandle(BACKUP_FOLDER_NAME, { create: true });
        if (!location.backupFolder) {
            location.backupFolder = await backupFolderName(location.dirHandle!, location.fileHandle.name);
        }
        const wikiBackupDir = await backupDir.getDirectoryHandle(location.backupFolder, { create: true });
        if (!location.backupsMoved) {
            location.backupsMoved = true;
            try {
                await this.moveOldBackups(backupDir, location.fileHandle.name, wikiBackupDir, location.backupFolder);
            } catch (err) {
                logDebug("Could not move or rename older backups: %o", err);
            }
        }
        // Strictly increasing, so two saves in the same millisecond keep separate backups.
        this.lastBackupTime = Math.max(Date.now(), this.lastBackupTime + 1);
        const backupFileName = backupName(this.lastBackupTime, location.backupFolder);
        logDebug("Backing up wiki file to %o", backupFileName);
        const backupFile = await wikiBackupDir.getFileHandle(backupFileName, { create: true });
        await writeFile(backupFile, text);

        try {
            await this.pruneBackups(wikiBackupDir, location.backupFolder);
        } catch (err) {
            logDebug("Could not remove old backups: %o", err);
        }
        try {
            await this.listBackups(location.dirHandle!, wikiBackupDir, location.backupFolder, location.fileHandle.name);
        } catch (err) {
            logDebug("Could not list the backups: %o", err);
        }
    }

    // Deletes dated backups so that the number to keep stay, spread over time. Other files are
    // left alone.
    async pruneBackups(wikiBackupDir: FileSystemDirectoryHandle, prefix: string) {
        const keep = backupsToKeep(this.wiki);
        if (keep === 0) {
            return;
        }
        const names = await datedBackups(wikiBackupDir, prefix);
        for (const name of backupsToRemove(names, keep, Date.now())) {
            logDebug("Removing old backup %o", name);
            await wikiBackupDir.removeEntry(name);
        }
    }

    // Older backups, named after the time only: up to 0.11 in backups/<wiki file name>/,
    // extension included, and in 0.12 in the new folder. Moves them into the new folder with names
    // that start with the wiki's name, then removes the old folder if nothing else is in it.
    private async moveOldBackups(backupDir: FileSystemDirectoryHandle, oldName: string, newDir: FileSystemDirectoryHandle, prefix: string) {
        if (oldName !== prefix) {
            let oldDir: FileSystemDirectoryHandle | null = null;
            try {
                oldDir = await backupDir.getDirectoryHandle(oldName);
            } catch (err) {
                // no backups from before 0.12
            }
            if (oldDir) {
                await renameTimeOnlyBackups(oldDir, newDir, prefix);
                try {
                    await backupDir.removeEntry(oldName);
                } catch (err) {
                    logDebug("Kept %o: other files are in it", oldName);
                }
            }
        }
        await renameTimeOnlyBackups(newDir, newDir, prefix);
    }

    // `interactive` is false for autosaves: they never open a picker, a permission prompt or a
    // question, so that declining one doesn't bring it back after every edit.
    async saveToDisk(text: string, interactive = true) {
        let location = await this.getLocation(interactive);
        try {
            location = await this.followWikiFileName(location, interactive);
            await this.writeTo(location, text, interactive);
        } catch (err) {
            // The file or its folder was moved or deleted: ask for a new one, without an alert.
            if (errorName(err) === "NotFoundError") {
                this.location = null;
                await this.forgetGone();
                throw new SaveError(goneMessage(locationName(location)), err, "choose");
            }
            throw err;
        }
    }

    private async writeTo(location: SaveLocation, text: string, interactive: boolean) {
        await ensurePermission(location.permissionHandle, interactive);

        const checkConsistency = this.shouldCheckConsistency();
        const overwrite = this.overwriteNext;
        this.overwriteNext = false;
        if (checkConsistency && !overwrite) {
            await this.checkConsistency(location);
        }

        // Where TiddlyWiki could not write the revision mark, the saver adds it.
        const content = textRevision(text) === null && coreLeavesOutRawMarkup() ? withRevision(text, revisionNow()) : text;

        if (location.style === SaverStyle.SingleFileVersionBackup) {
            await this.saveBackup(location, content);
        }

        await writeFile(location.fileHandle, content);
        // Only remember what the file looks like once the new content is actually on disk.
        location.writtenFiles.add(location.fileHandle.name);
        location.unverified = false;
        this.revision = textRevision(content);
        if (checkConsistency) {
            const written = await location.fileHandle.getFile();
            location.stamp = { lastModified: written.lastModified, size: written.size };
        } else {
            location.stamp = null;
        }
    }

    save(text: string, method: SaverCapability, callback: TWSaverCB) {
        setupLogging(this.wiki);
        if (!isEnabled(this.wiki)) {
            logDebug("Not saving since this saver is not enabled.");
            return false;
        }

        logDebug("Saving with method %o", method);
        const interactive = method !== SaverCapability.AutoSave;
        const run = () => this.saveToDisk(text, interactive);
        const result = this.queue.then(run, run);
        this.queue = result.catch(() => {});

        result.then(() => {
            this.saveSettled = true;
            this.dialogShownFor = null;
            logDebug("Successfully saved to file system");
            this.updateStatus({ state: "ready", permission: "granted", "last-saved": tiddlyWikiDate(new Date()), error: "", "can-reload": "", "website-version": "" });
            callback(null);
        }, err => {
            // Not calling back leaves the wiki unsaved, without an alert.
            const message = this.reportFailure(err, interactive);
            if (message !== null) {
                callback(message);
            }
        });

        // Always true once we have tried: returning false makes TiddlyWiki also try the next saver.
        return true;
    }

    // Shows why a save, or choosing the file, failed. What the user can act on goes in the status
    // and, unless they cancelled, in the dialog; autosaves show the dialog once per situation, so
    // that "Not now" holds. Returns null then, and otherwise the message for TiddlyWiki's alert,
    // which already says "Error while saving": the browser's message is enough.
    private reportFailure(err: unknown, interactive: boolean): string | null {
        this.saveSettled = true;
        logDebug("Encountered error while saving: %o", err);
        const message = err instanceof SaveError ? err.message : errorText(err);
        const needs = err instanceof SaveError ? err.needs : undefined;
        if (needs) {
            const help = needs === "conflict" && err instanceof SaveError ? err.help : undefined;
            const state: SaverState = needs === "cancelled" ? "choose" : needs === "declined" || needs === "ask" ? "error" : needs;
            this.updateStatus({
                state, error: message,
                "can-reload": needs === "conflict" ? (help && help.reload ? "yes" : "no") : "",
                "website-version": help && help.website ? "yes" : ""
            });
            if (needs !== "cancelled" && needs !== "declined" && (interactive || this.dialogShownFor !== this.situation())) {
                this.showDialog();
            }
            return null;
        }
        this.updateStatus({ state: "error", error: message });
        this.refreshPermission();
        return message;
    }

    // "Forget the file": forgets the file or folder remembered for this wiki, and the next save
    // asks for one, even if forgetting failed. Saves wait until it is forgotten.
    reset() {
        setupLogging(this.wiki);
        logDebug("Forgetting the file...");
        this.queue = this.queue.then(forgetRememberedHandle);
        this.location = null;
        this.askForLocation = true;
        this.clearBackupList();
        this.updateStatus({
            ...EMPTY_STATUS,
            state: "choose",
            "opened-from": this.status["opened-from"],
            "suggested-name": this.status["suggested-name"],
            "page-file": this.status["page-file"],
            "page-folder": this.status["page-folder"]
        });
        logDebug("The next save asks for a file.");
    }
}

// TiddlyWiki asks this once, when the wiki opens. The saver is created whenever the browser
// can save files, even with the plugin turned off: save() then passes saves on to the other
// savers, and turning the plugin on works without reloading.
const canSave = (handler: SaverHandler) => {
    try {
        setupLogging(handler.wiki);
        // A backup opened in a tab is a copy to look at, and stays as it was saved: saving it is
        // left to TiddlyWiki's other savers, which download it.
        if (isBackupCopy()) {
            writeStatus(handler.wiki, { ...EMPTY_STATUS, state: "copy" });
            return false;
        }
        const supported = typeof window.showSaveFilePicker === "function" && window.isSecureContext;
        if (!supported) {
            writeStatus(handler.wiki, { ...EMPTY_STATUS, state: "unsupported" });
        }
        return supported;
    } catch(err) {
        logDebug(err);
        return false;
    }
};

const create = (wiki: TWWiki) => {
    const result = new FileSystemSaver(wiki);
    result.ready = result.startup();
    return result;
};

module.exports = {
    canSave,
    create
};
