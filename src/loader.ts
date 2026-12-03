/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/loader.js
type: application/javascript
module-type: library

The wiki loader, a site whose service worker serves wikis from folders: whether this page is a
wiki there, and where that wiki saves.

\*/
import { logDebug, SaverStyle } from "./config";
import { SaveError } from "./errors";
import { ensurePermission, folderExists } from "./files";
import { isServedFromWeb } from "./page";
import { SaveLocation } from "./location";

// A wiki in the loader: its name there, its filename, and the folder of its file.
export interface LoaderWiki {
    name: string;
    file: string;
    folder: FileSystemDirectoryHandle;
}

// The handoff: the page asks the service worker of its site, and the loader answers with the
// wiki and its folder when the page is a wiki's own address. A loader with another version of
// the handoff is not used.
const HANDOFF = "nativesaver-loader";
const PROTOCOL = 1;
// How long the service worker gets to answer. Saves wait for the answer.
const ANSWER_MS = 1000;

let answer: Promise<LoaderWiki | null> | null = null;

// The wiki this page is in the loader, or null for any other page. Asked once per visit, and
// only of a site with a service worker.
export function loaderWiki(): Promise<LoaderWiki | null> {
    if (!answer) {
        answer = askLoader().catch(err => {
            logDebug("Could not ask the service worker: %o", err);
            return null;
        });
    }
    return answer;
}

async function askLoader(): Promise<LoaderWiki | null> {
    const workers = isServedFromWeb() ? window.navigator.serviceWorker : undefined;
    const registration = workers && await workers.getRegistration();
    // No need to wait for `ready`: a wiki in the loader only loads once that worker is active.
    const worker = registration && registration.active;
    if (!worker) {
        return null;
    }
    const channel = new window.MessageChannel();
    const reply = await new Promise<any>(resolve => {
        const timer = window.setTimeout(() => resolve(null), ANSWER_MS);
        channel.port1.onmessage = event => {
            window.clearTimeout(timer);
            resolve(event.data);
        };
        worker.postMessage({ type: HANDOFF, protocol: PROTOCOL }, [channel.port2]);
    });
    channel.port1.close();
    logDebug("The service worker answers %o", reply);
    const isWiki = reply && reply.type === HANDOFF && reply.protocol === PROTOCOL && reply.wiki === true
        && typeof reply.name === "string" && typeof reply.file === "string" && reply.folder && reply.folder.kind === "directory";
    return isWiki ? { name: reply.name, file: reply.file, folder: reply.folder } : null;
}

// In the loader, the wiki saves to its folder, with backups or not: the choice of the file or
// the folder does not apply.
export const loaderStyle = (style: SaverStyle) => style === SaverStyle.SingleFileVersionBackup ? style : SaverStyle.SingleFileFolder;

// Where the wiki in the loader saves, once Chrome allows writing to the folder.
export async function loaderLocation(loader: LoaderWiki, style: SaverStyle, interactive: boolean): Promise<SaveLocation> {
    await ensurePermission(loader.folder, interactive);
    // Created again if it was deleted, as the wiki file of a chosen folder is. Without the folder,
    // saves stop: in the loader, no picker opens to choose another one.
    const fileHandle = await loader.folder.getFileHandle(loader.file, { create: true }).catch(async err => {
        throw await folderExists(loader.folder) ? err : new SaveError(`The folder "${loader.folder.name}" was moved or deleted. Add it again in the loader.`, err, "ask");
    });
    // The user did not choose the file: its first save is checked.
    return { style, fileHandle, dirHandle: loader.folder, permissionHandle: loader.folder, remembered: false, picked: false, unverified: true, stamp: null, writtenFiles: new Set(), nameSetting: "", loader: loader.name };
}

// The wiki file in the loader, else null. Asks nothing.
export async function loaderFile(): Promise<FileSystemFileHandle | null> {
    const loader = await loaderWiki();
    return loader ? loader.folder.getFileHandle(loader.file) : null;
}
