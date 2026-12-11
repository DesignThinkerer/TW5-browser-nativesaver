/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/files.js
type: application/javascript
module-type: library

Reading and writing through File System Access handles.

\*/
import { logDebug } from "./config";
import { errorName, notAllowedMessage, SaveError } from "./errors";

export async function queryReadWrite(handle: FileSystemHandle): Promise<PermissionState | null> {
    try {
        return await handle.queryPermission({ mode: "readwrite" });
    } catch (err) {
        logDebug("Could not query permission: %o", err);
        return null;
    }
}

export async function promptReadWrite(handle: FileSystemHandle, skipQuery = false): Promise<PermissionState | null> {
    try {
        if (!skipQuery && (await handle.queryPermission({ mode: "readwrite" })) === "granted") {
            return "granted";
        }
        return await handle.requestPermission({ mode: "readwrite" });
    } catch (err) {
        logDebug("Could not ask for permission: %o", err);
        return null;
    }
}

export async function hasFile(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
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

// Whether a folder still exists: listing a moved or deleted folder fails with "not found".
export async function folderExists(dir: FileSystemDirectoryHandle): Promise<boolean> {
    try {
        await dir.values().next();
        return true;
    } catch (err) {
        return errorName(err) !== "NotFoundError";
    }
}

// Whether the file or folder `handle` still exists. Any other failure leaves it to the next save.
export async function stillExists(handle: FileSystemHandle): Promise<boolean> {
    if (handle.kind === "directory") {
        return folderExists(handle as FileSystemDirectoryHandle);
    }
    try {
        await (handle as FileSystemFileHandle).getFile();
        return true;
    } catch (err) {
        return errorName(err) !== "NotFoundError";
    }
}

// Makes sure we may write through `handle`. Chrome can revoke access, for example after the tab
// has been in the background for a while; asking again needs a recent click, and autosaves
// don't ask.
export async function ensurePermission(handle: FileSystemHandle, interactive: boolean): Promise<void> {
    if ((await handle.queryPermission({ mode: "readwrite" })) === "granted") {
        return;
    }
    if (!interactive) {
        throw new SaveError(`Your browser needs permission to save to "${handle.name}".`, undefined, "allow");
    }

    let status: PermissionState;
    try {
        status = await handle.requestPermission({ mode: "readwrite" });
    } catch (err) {
        if (errorName(err) === "SecurityError") {
            throw new SaveError(`Your browser needs permission to save to "${handle.name}".`, err, "allow");
        }
        throw err;
    }

    if (status !== "granted") {
        throw new SaveError(notAllowedMessage(handle.name), undefined, "allow");
    }
}

// Writes `content`, a text or a copy of a file, through a temporary file that replaces the
// original only when complete.
export async function writeFile(fileHandle: FileSystemFileHandle, content: string | Blob): Promise<void> {
    const writable = await fileHandle.createWritable();
    try {
        await writable.write(content);
        await writable.close();
    } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
    }
}

// Removes the file `name` from `dir`. Chrome answers abort() on a writable before it releases
// the file's lock, so a removal right after can be refused: it is tried again, for half a second.
export async function removeFile(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
        try {
            await dir.removeEntry(name);
            return;
        } catch (err) {
            if (errorName(err) !== "NoModificationAllowedError" || attempt === 10) {
                throw err;
            }
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
}
