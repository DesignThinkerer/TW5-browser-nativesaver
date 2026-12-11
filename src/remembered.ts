/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/remembered.js
type: application/javascript
module-type: library

The file or folder remembered for this wiki between visits, in the browser's IndexedDB.

\*/
import { ALLOW_INDEXED_DB_FIELD, logDebug, setting, TWWiki, UNIQUE_PLUGIN_ID, YES } from "./config";
import { isServedFromFS } from "./page";

// The database has one store, where each wiki's handle is under a key made from its address.
// The names are those of the fork's origin, and are a documented format for plugins that read the
// remembered handle before TiddlyWiki boots.
export const HANDLE_DB_NAME = `FileHandles-${UNIQUE_PLUGIN_ID}`;
export const HANDLE_DB_VERSION = 1;
export const HANDLE_STORE_NAME = "FileHandles";
export const HANDLE_KEY_PREFIX = "CURRENT_FILE_HANDLE";

// Whether the file may be remembered between visits: always over http(s), and from disk only
// with "Remember the wiki file between visits". Pages opened from disk are one origin in
// Chromium browsers (crbug.com/1202597): any of them could read the handle.
export function canUseIndexedDB(wiki: TWWiki): boolean {
    return !isServedFromFS() || setting(wiki, ALLOW_INDEXED_DB_FIELD) === YES;
}

// The result of an IndexedDB request.
function result<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

// Settles when the transaction is committed, or fails or is aborted.
function committed(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error("The transaction was aborted"));
    });
}

// Opens the database, with its store the first time. If an earlier script opened version 1 without
// creating the store, deletes the empty database and opens it again at version 1.
async function openDatabase(recreate = true): Promise<IDBDatabase> {
    const request = window.indexedDB.open(HANDLE_DB_NAME, HANDLE_DB_VERSION);
    request.onupgradeneeded = () => {
        // No keyPath or autoIncrement: keys are stored apart from values, which can then be of
        // any kind.
        if (!request.result.objectStoreNames.contains(HANDLE_STORE_NAME)) {
            request.result.createObjectStore(HANDLE_STORE_NAME);
        }
    };
    const db = await result(request);
    // Never block a version change, or the deletion of the database, while holding a connection.
    db.onversionchange = () => db.close();
    if (recreate && db.objectStoreNames && !db.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        db.close();
        await new Promise<void>((resolve, reject) => {
            const del = window.indexedDB.deleteDatabase(HANDLE_DB_NAME);
            del.onsuccess = () => resolve();
            del.onerror = del.onblocked = () => reject(del.error || new Error("Could not recreate handle database"));
        });
        return openDatabase(false);
    }
    return db;
}

// Opens the database for this wiki's handle. Fails where the browser has no IndexedDB, or the
// page may not use it (see canUseIndexedDB).
async function openHandleStore(wiki: TWWiki): Promise<IDBDatabase> {
    if (!window.indexedDB) {
        throw new Error("This browser has no IndexedDB");
    }
    if (!canUseIndexedDB(wiki)) {
        throw new Error("A page opened from disk may not remember the file");
    }
    return openDatabase();
}

// Runs `operation` on the store of handles, in a transaction of `mode`, and closes `db` once the
// transaction is over.
async function inStore<T>(db: IDBDatabase, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    try {
        const transaction = db.transaction([HANDLE_STORE_NAME], mode);
        const [value] = await Promise.all([result(operation(transaction.objectStore(HANDLE_STORE_NAME))), committed(transaction)]);
        return value;
    } finally {
        db.close();
    }
}

// The key of this wiki's handle.
export const handleStorageKey = async () => HANDLE_KEY_PREFIX + (await pageHash());
const storageKey = handleStorageKey;

// The hash of the page's address, without the #fragment: it changes with permalinks and
// navigation, not with the wiki file.
export const pageHash = () => hashToString(window.location.href.split("#")[0]);

// The SHA-256 hash of `text`, in hex.
async function hashToString(text: string): Promise<string> {
    const hashBytes = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    // Two hex digits per byte, or different hashes can produce the same string.
    return Array.from(new Uint8Array(hashBytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Remembers `handle` for this wiki, for the next visits: whether it could be.
export async function rememberHandle(wiki: TWWiki, handle: FileSystemHandle): Promise<boolean> {
    try {
        const key = await storageKey();
        await inStore(await openHandleStore(wiki), "readwrite", store => store.put(handle, key));
        return true;
    } catch (err) {
        logDebug("Could not remember the %s: %o", handle.kind, err);
        return false;
    }
}

// Forgets the file or folder remembered for this wiki. Other wikis on the same site keep theirs.
// Done whatever "Remember the wiki file between visits" says, since it only removes data.
export async function forgetRememberedHandle(): Promise<void> {
    if (!window.indexedDB) {
        return;
    }
    try {
        const key = await storageKey();
        await inStore(await openDatabase(), "readwrite", store => store.delete(key));
        logDebug("Forgot the remembered file or folder");
    } catch (err) {
        logDebug("Could not forget the remembered file or folder: %o", err);
    }
}

// The handle remembered for this wiki, if any, without asking the user for anything.
export async function readRememberedHandle(wiki: TWWiki): Promise<FileSystemHandle | null> {
    try {
        const key = await storageKey();
        const handle: unknown = await inStore(await openHandleStore(wiki), "readonly", store => store.get(key));
        return handle && typeof handle === "object" && "kind" in handle ? handle as FileSystemHandle : null;
    } catch (err) {
        logDebug("Could not read the remembered file or folder: %o", err);
        return null;
    }
}
