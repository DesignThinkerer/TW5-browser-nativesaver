/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/saver.js
type: application/javascript
module-type: saver

Main module for saving to a file from a browser. Only Chromium based browsers currently
support the necessary APIs.

\*/
enum SaverCapability {
    Save = "save",
    AutoSave = "autosave",
    Download = "download"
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
    modal: TWModalManager;
}

interface SaverHandler {
    wiki: TWWiki;
}

declare const module: {exports: any};

const PLUGIN_NAME = "slaymaker1907/browser-nativesaver";
const BASE_TIDDLER_PATH = `$:/plugins/${PLUGIN_NAME}`;
const PLUGIN_SETTINGS_DATA = `${BASE_TIDDLER_PATH}/settings-data`
const PLUGIN_SETTINGS_TIDDLER = `${BASE_TIDDLER_PATH}/settings`
const ENABLE_LOGGING_FIELD = "enable-logging?";
const ENABLE_SAVER_FIELD = "enable-saver?";
const CHECK_CONSISTENCY_FIELD = "check-consistency?";
const SAVER_STYLE_FIELD = "save-style";
const ALLOW_INDEXED_DB_FIELD = "allow-indexedDB?";
const WIKI_FILENAME_FIELD = "wiki-file-name";
const SHOW_WELCOME_MODAL_FIELD = "show-welcome-modal?";
const YES = "yes";
const UNIQUE_PLUGIN_ID = "QqiTNHy4qkN9TtIYbd5i";
const WELCOME_PAGE = "$:/plugins/slaymaker1907/browser-nativesaver/welcome";
const BACKUP_FOLDER_NAME = "backups";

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
 * reject when it faild and/or aborts.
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
const IDB_RELAXED = "relaxed";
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
        // Never block "Reset file save location" (which deletes the database) while we hold a connection.
        db.onversionchange = () => db.close();
        logDebug("Successfully opened database for storing file handles %o.", db)
        return db;
    } catch (err) {
        logDebug("Could not open database for storing file handles: %o", err);
        throw err;
    }
};

const requestFileHandle = async (startIn?: FileSystemHandle) => {
    for (let i = 0; i < 2; i++) {
        const result = await window.showSaveFilePicker({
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
            startIn
        } as any);
        logDebug("Received file handle: %o", result)
        if (result.kind === "file") {
            return result;
        }
        alert("File input must be a file, not a directory.");
    }

    return await Promise.reject("Could not get file for saving.");
}

const requestDirectoryHandle = async (startIn?: FileSystemHandle) => {
    for (let i = 0; i < 2; i++) {
        const result = await window.showDirectoryPicker({
            id: UNIQUE_PLUGIN_ID,
            startIn
        } as any);
        logDebug("Received directory handle: %o", result)
        if (result.kind === "directory") {
            return result;
        }
        alert("File input must be a directory, not a file.");
    }

    return await Promise.reject("Could not get directory for saving.");
}

const getIndexedDBKey = async () => {
    // Ignore the #fragment: it changes with permalinks and navigation, not with the wiki file.
    const wikiUrl = window.location.href.split("#")[0];
    return CURRENT_FILE_HANDLE_NAME + (await hashToString(wikiUrl));
}

interface IndexedDBCacheable<T> {
    requestNew(): Promise<T>;
    oldIsValid(old: any): old is T;
}

async function getCachedHandle<T extends FileSystemHandle>(wiki: TWWiki, cacheable: IndexedDBCacheable<T>): Promise<T> {
    const storageKey = await getIndexedDBKey();
    logDebug("Computed storage key to be: [%s]", storageKey);

    let db: IDBDatabase;
    try {
        db = await tryCreateHandleStore(wiki);
    } catch (err) {
        logDebug("Could not get handle store due to error, must request file location from user: %o", err);
        return await cacheable.requestNew();
    }

    try {
        let previousHandle: unknown;
        try {
            const transaction = db.transaction([DB_HANDLE_OBJECT_STORE_NAME], IDB_READONLY);
            previousHandle = await idbRequestToPromise(transaction.objectStore(DB_HANDLE_OBJECT_STORE_NAME).get(storageKey));
        } catch (err) {
            logDebug("Could not read the stored file handle: %o", err);
        }

        if (cacheable.oldIsValid(previousHandle)) {
            logDebug("Found a previous file handle so try to avoid duplicate requests to user for file location %o", previousHandle);
            try {
                const status = await previousHandle.requestPermission({ mode: "readwrite" });
                logDebug("Requesting permission for RW on file returned status: %o", status);
                if (status === "granted") {
                    return previousHandle;
                }
            } catch (err) {
                logDebug("Could not get permission for the previous handle: %o", err);
            }
        }

        const handle = await cacheable.requestNew();
        try {
            const transaction = db.transaction([DB_HANDLE_OBJECT_STORE_NAME], IDB_READWRITE);
            transaction.objectStore(DB_HANDLE_OBJECT_STORE_NAME).put(handle, storageKey);
            await getTransactionCommitPromise(transaction);
            logDebug("Successfully saved file handle %o to object store.", handle);
        } catch (err) {
            logDebug("Could not save file handle %o to object store (user will have to select file once they refresh): %o",
                handle, err);
        }

        return handle;
    } finally {
        db.close();
    }
}

const getFileHandle = (wiki: TWWiki, startHandle?: FileSystemHandle) => {
    function isFileHandle(obj: any): obj is FileSystemFileHandle {
        return obj && obj.kind === "file";
    }

    return getCachedHandle(wiki, {
        requestNew: () => requestFileHandle(startHandle),
        oldIsValid: isFileHandle
    });
}

const getDirectoryHandle = async (wiki: TWWiki, startHandle?: FileSystemHandle) => {
    function isDirectoryHandle(obj: any): obj is FileSystemDirectoryHandle {
        return obj && obj.kind === "directory"
    }

    return getCachedHandle(wiki, {
        requestNew: () => requestDirectoryHandle(startHandle),
        oldIsValid: isDirectoryHandle
    });
}

// Returns a string hash in hex for easy comparison and printing.
async function hashToString(data: string | ArrayBuffer): Promise<string> {
    let buffer: ArrayBuffer;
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

async function getWikiFileName(wiki: TWWiki): Promise<string> {
    const explicitName = wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(WIKI_FILENAME_FIELD);

    if (!explicitName || explicitName.trim() === "") {
        const wikiButtonFilename = wiki.getTiddler("$:/config/SaveWikiButton/Filename");
        const siteTitle = wiki.getTiddler("$:/SiteTitle");

        if (wikiButtonFilename) {
            return wikiButtonFilename.getFieldString("text").trim();
        } else if (siteTitle) {
            return `${siteTitle.getFieldString("text").trim()}.html`;
        } else {
            return "index.html"
        }
    } else {
        return explicitName.trim();
    }
}

// An error whose message is written for the user and shown as is.
class SaveError extends Error {
    constructor(message: string, public readonly cause?: unknown) {
        super(message);
        this.name = "SaveError";
    }
}

function errorName(err: unknown): string | undefined {
    return err ? (err as { name?: string }).name : undefined;
}

function errorText(err: unknown): string {
    const message = err ? (err as { message?: string }).message : undefined;
    return message || String(err);
}

// Turns an error from choosing the file into a message telling the user what to do.
function locationErrorMessage(err: unknown): string {
    switch (errorName(err)) {
        case "AbortError":
            return "No file was chosen, so the wiki was not saved. Save again to choose a file.";
        case "SecurityError":
            return "Choosing where to save the wiki needs a click. Click the save button to try again.";
        default:
            return `Could not open the wiki file: ${errorText(err)}`;
    }
}

// Makes sure we may write through `handle`. Chrome can revoke access, for example after the tab
// has been in the background for a while; asking again needs a recent click.
async function ensurePermission(handle: FileSystemHandle): Promise<void> {
    if ((await handle.queryPermission({ mode: "readwrite" })) === "granted") {
        return;
    }

    let status: PermissionState;
    try {
        status = await handle.requestPermission({ mode: "readwrite" });
    } catch (err) {
        if (errorName(err) === "SecurityError") {
            throw new SaveError("Chrome needs your permission again to write the wiki file. Click the save button to allow it.", err);
        }
        throw err;
    }

    if (status !== "granted") {
        throw new SaveError("Permission to write the wiki file was not granted.");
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
}

class FileSystemSaver implements TWSaver {
    public info: SaverInfo = {
        name: PLUGIN_NAME,
        priority: 100000,
        capabilities: [SaverCapability.Save, SaverCapability.AutoSave]
    };
    private location: SaveLocation | null = null;
    // Hash of the text this tab last wrote, for the consistency check.
    private prevPageHash: string | null = null;
    // Saves run one after another, never interleaved.
    private queue: Promise<void> = Promise.resolve();

    constructor(private wiki: TWWiki) {
        setupLogging(wiki);
        logDebug("Constructing a FileSystemSaver");
    }

    // Returns where to save for the current save style, asking the user if needed.
    // Nothing is cached on failure, so the next save asks again.
    async getLocation(): Promise<SaveLocation> {
        const style = getSaverStyle(this.wiki);
        if (this.location && this.location.style !== style) {
            logDebug("Save style changed to %o, choosing a new location.", style);
            this.location = null;
            this.prevPageHash = null;
        }

        if (!this.location) {
            try {
                if (style === SaverStyle.SingleFile) {
                    const fileHandle = await getFileHandle(this.wiki);
                    this.location = { style, fileHandle, permissionHandle: fileHandle };
                } else {
                    const dirHandle = await getDirectoryHandle(this.wiki);
                    const wikiFileName = await getWikiFileName(this.wiki);
                    logDebug("Filename of wiki is: %o", wikiFileName);
                    const fileHandle = await dirHandle.getFileHandle(wikiFileName, { create: true });
                    this.location = { style, fileHandle, dirHandle, permissionHandle: dirHandle };
                }
            } catch (err) {
                throw new SaveError(locationErrorMessage(err), err);
            }
        }

        return this.location;
    }

    shouldCheckConsistency() {
        // On unless explicitly turned off, matching the checkbox default.
        return this.wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(CHECK_CONSISTENCY_FIELD) !== "no";
    }

    // Refuses to save if the file no longer holds what this tab last wrote.
    async checkConsistency(fileHandle: FileSystemFileHandle) {
        if (!this.prevPageHash) {
            logDebug("No previous known hash to compare against");
            return;
        }

        logDebug("Reading current value to check consistency");
        const currentText = await (await fileHandle.getFile()).text();
        const currentHash = await hashToString(currentText);
        if (currentHash !== this.prevPageHash) {
            logDebug("Expected hash to be [%s] but it is currently [%s]", this.prevPageHash, currentHash);
            throw new SaveError("Previous page source does not match the current text: the wiki file was changed outside this tab since the last save. Reload the wiki before saving again.");
        }

        logDebug("Previous value matches the current value so saving is safe");
    }

    async saveBackup(location: SaveLocation, text: string) {
        const backupDir = await location.dirHandle!.getDirectoryHandle(BACKUP_FOLDER_NAME, { create: true });
        const wikiBackupDir = await backupDir.getDirectoryHandle(location.fileHandle.name, { create: true });
        const backupFileName = `${await hashToString(text)}.html`;
        logDebug("Backing up wiki file to %o", backupFileName);
        const backupFile = await wikiBackupDir.getFileHandle(backupFileName, { create: true });
        await writeFile(backupFile, text);
    }

    async saveToDisk(text: string) {
        const location = await this.getLocation();
        await ensurePermission(location.permissionHandle);

        const checkConsistency = this.shouldCheckConsistency();
        if (checkConsistency) {
            await this.checkConsistency(location.fileHandle);
        }

        if (location.style === SaverStyle.SingleFileVersionBackup) {
            await this.saveBackup(location, text);
        }

        await writeFile(location.fileHandle, text);
        // Only remember the new content once it is actually on disk.
        this.prevPageHash = checkConsistency ? await hashToString(text) : null;
    }

    save(text: string, method: SaverCapability, callback: TWSaverCB) {
        setupLogging(this.wiki);
        if (!isEnabled(this.wiki)) {
            logDebug("Not saving since this saver is not enabled.");
            return false;
        }

        logDebug("Saving with method %o", method);
        const run = () => this.saveToDisk(text);
        const result = this.queue.then(run, run);
        this.queue = result.catch(() => {});

        result.then(() => {
            logDebug("Successfully saved to file system");
            callback(null);
        }, err => {
            logDebug("Encountered error while saving: %o", err);
            callback(err instanceof SaveError ? err.message : `Encountered error while saving to file system: [${errorText(err)}]`);
        });

        // Always true once we have tried: returning false makes TiddlyWiki also try the next saver.
        return true;
    }

    reset() {
        logDebug("Reseting file saver...");
        try {
            window.indexedDB.deleteDatabase(DB_NAME);
        } catch(err) {
            logDebug("Failed to delete file save location: %o", err);
        }
        setupLogging(this.wiki);
        this.location = null;
        this.prevPageHash = null;
        logDebug("Reset file save location.");
    }
}

// Has one parameter, wiki if necessary
const canSave = (handler: SaverHandler) => {
    try {
        setupLogging(handler.wiki);
        return isEnabled(handler.wiki) && (!!window.showOpenFilePicker) && window.isSecureContext;
    } catch(err) {
        logDebug(err);
        return false;
    }
};

let currentSaver: FileSystemSaver | null = null;

// Also has access to wiki if necessary
const create = (wiki: TWWiki) => {
    const result = new FileSystemSaver(wiki);
    currentSaver = result;

    // Wait one event cycle before trying to show the welcome page.
    window.setTimeout(() => {
        if (wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(SHOW_WELCOME_MODAL_FIELD) === YES) {
            logDebug("Showing welcome modal.");
            const modal = (window as any).$tw.modal as TWModalManager;
            modal.display(WELCOME_PAGE);
        } else {
            logDebug("Not showing welcome modal since it is not enabled.");
        }
    }, 0);

    return result;
};

module.exports = {
    canSave,
    create,
    getCurrentSaver: () => currentSaver
};
