/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/remembered.js
type: application/javascript
module-type: library

The file or folder remembered for this wiki between visits, in the browser's IndexedDB.

\*/
import { ALLOW_INDEXED_DB_FIELD, logDebug, setting, TWWiki, UNIQUE_PLUGIN_ID, YES } from "./config";
import { isServedFromFS } from "./page";

// Whether the file may be remembered between visits: always over http(s), and from disk only
// with "Remember the wiki file between visits".
export function canUseIndexedDB(wiki: TWWiki): boolean {
    return !isServedFromFS() || setting(wiki, ALLOW_INDEXED_DB_FIELD) === YES;
}

// The result of an IndexedDB request.
function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

// Settles when the transaction is committed, or fails or is aborted.
const getTransactionCommitPromise = (transaction: IDBTransaction) => {
    return new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = transaction.onabort = () => reject(transaction.error || "Transaction aborted/failed");
    });
};

const DB_VERSION = 1;
const DB_NAME = `FileHandles-${UNIQUE_PLUGIN_ID}`;
const DB_HANDLE_OBJECT_STORE_NAME = "FileHandles";
const CURRENT_FILE_HANDLE_NAME = "CURRENT_FILE_HANDLE";
const IDB_READWRITE = "readwrite";
const IDB_READONLY = "readonly";
export const tryCreateHandleStore = async (wiki: TWWiki) => {
    if (!window.indexedDB) {
        const message = "Cannot save file handle across browser sessions because your browser does not support IndexedDB.";
        logDebug(message);
        return Promise.reject(message);
    } else if (!canUseIndexedDB(wiki)) {
        const message = "It is not secure to save sensitive data to IndexedDB for a page that is not from a web server.";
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

    dbOpenRequest.onupgradeneeded = () => {
        // No keyPath or autoIncrement: keys are stored apart from values, which can then be of
        // any kind.
        dbOpenRequest.result.createObjectStore(DB_HANDLE_OBJECT_STORE_NAME);
    };

    const db = await idbRequestToPromise(dbOpenRequest);
    // Never block a version change, or the deletion of the database, while holding a connection.
    db.onversionchange = () => db.close();
    return db;
};

export const getIndexedDBKey = async () => CURRENT_FILE_HANDLE_NAME + (await pageHash());

// The hash of the page's address, without the #fragment: it changes with permalinks and
// navigation, not with the wiki file.
export const pageHash = () => hashToString(window.location.href.split("#")[0]);

// The SHA-256 hash of `text`, in hex.
async function hashToString(text: string): Promise<string> {
    const hashBytes = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    // Two hex digits per byte, or different hashes can produce the same string.
    return Array.from(new Uint8Array(hashBytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function readStoredHandle(db: IDBDatabase, storageKey: string): Promise<unknown> {
    try {
        const transaction = db.transaction([DB_HANDLE_OBJECT_STORE_NAME], IDB_READONLY);
        return await idbRequestToPromise(transaction.objectStore(DB_HANDLE_OBJECT_STORE_NAME).get(storageKey));
    } catch (err) {
        logDebug("Could not read the stored file handle: %o", err);
        return undefined;
    }
}

// Remembers `handle` for this wiki.
export async function storeHandle(db: IDBDatabase, storageKey: string, handle: FileSystemHandle): Promise<void> {
    const transaction = db.transaction([DB_HANDLE_OBJECT_STORE_NAME], IDB_READWRITE);
    transaction.objectStore(DB_HANDLE_OBJECT_STORE_NAME).put(handle, storageKey);
    await getTransactionCommitPromise(transaction);
}

// Forgets the file or folder remembered for this wiki. Other wikis on the same site keep theirs.
// Done whatever "Remember the wiki file between visits" says, since it only removes data.
export async function forgetRememberedHandle(): Promise<void> {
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
export async function readRememberedHandle(wiki: TWWiki): Promise<FileSystemHandle | null> {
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
