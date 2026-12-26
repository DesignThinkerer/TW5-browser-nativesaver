/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/folder.js
type: application/javascript
module-type: library

For other plugins: the folder the wiki is saved in, and the files beside it, when they may write
there.

\*/
import { getSaverStyle, isEnabled, logDebug, SaverStyle, TWWiki, usesFolder, wikiFileNameSetting } from "./config";
import { ContentOnly, withNamedSaveLock, withSaveLock } from "./conflict";
import { goneMessage, SaveError } from "./errors";
import { folderExists, queryReadWrite } from "./files";
import { onWebDav } from "./listing";
import { givenWikiFileName, IsThisPage, knownWikiFileName, SaveLocation } from "./location";
import { Baseline, isSavedTiddler, isShadowChange, isSnapshotOnly, readSnapshotFile, snapshotCodeDiffers } from "./merge";
import { readRememberedHandle } from "./remembered";
import { ServerWiki } from "./put";
import { pageIsIn } from "./server";
import { handleStorage, WikiStorage } from "./storage";

declare const $tw: any;

const DEFAULT_SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;

export interface TiddlerFilesBridge {
    // Whether tiddler files are currently active for content (false when disabled, encrypted, or
    // on a server/device without writable tiddler files).
    isActive(): boolean;
    // Optional: whether `tiddler` stays in the HTML snapshot only.
    isSnapshotOnly?(tiddler: any, lookup?: (title: string) => any): boolean;
    // Optional: custom snapshot conflict check once the file on disk is parsed.
    hasSnapshotConflict?(info: { html: string, base: Map<string, any>, theirs: Map<string, any> }): boolean;
    // Optional: whether the wiki file on disk, changed elsewhere, has content that no tiddler file
    // has. A snapshot would lose it, so that is a conflict too. "yet": its page may still write it.
    // "files": the files have it all, and this page does not.
    hasContentOfItsOwn?(info: { html: string, base: Map<string, any>, theirs: Map<string, any> }): Promise<boolean | "yet" | "files">;
    // Optional: runs after a user click grants permission on or picks the wiki's folder, before
    // the snapshot is rendered. Returning `false` skips rewriting a non-empty snapshot.
    onFolderReady?(info: { picked: boolean }): Promise<boolean | void>;
    // Optional: milliseconds between periodic background snapshots while dirty (default 10 min).
    snapshotIntervalMs?(): number;
    // Optional: whether the tiddler's file had this page's version of it before `time`. For a
    // tiddler deleted in this page, `tiddler` is the version last saved, and the question is
    // whether its file was deleted by then. Tab sync does not send those to a tab opened at
    // `time` (`Date.now()`): it has read the files itself.
    writtenBefore?(title: string, tiddler: any, time: number): boolean;
}

// What the saver tells this module about itself.
export interface FolderSource {
    wiki: TWWiki;
    hasPickers?: boolean;
    askForLocation?(): boolean;
    // The place of the last save in this page, if any.
    location(): SaveLocation | null;
    // The wiki file's name as the saver already knows it (from startup or the last save), if any.
    wikiFileName?(): string | null;
    isThisPage: IsThisPage;
    // The wiki file on the page's server, when the server takes PUT and so saves the wiki.
    server(): Promise<ServerWiki | null>;
    // Whether TabSync is currently applying or dispatching an edit or deletion of `title` from another tab.
    isPeerChange?(title: string): boolean;
    readyState?(): boolean;
    allowAccess?(handle?: FileSystemHandle, skipQuery?: boolean): Promise<void>;
    chooseFile?(styleOverride?: SaverStyle): Promise<void>;
    forgetGoneFolder?(err: SaveError): Promise<void>;
    idle?(): Promise<void>;
    ensureLocation?(): Promise<SaveLocation>;
    checkFolderConflict?(location: SaveLocation): Promise<SaveError | null>;
    markFolderReady?(): Promise<void>;
    failAction?(err: unknown): void;
    saveNow?(): void;
    // `again`: also after a save that failed.
    canTakeSnapshot?(again: boolean): boolean;
    armSnapshot?(done: (ok: boolean) => void): void;
    clearArmedSnapshot?(done: (ok: boolean) => void): void;
}

let source: FolderSource | null = null;
let cachedStorage: { folder: FileSystemDirectoryHandle, storage: WikiStorage } | null = null;
let cachedWikiFile: { folder: FileSystemDirectoryHandle, name: string } | null = null;
let tiddlerFiles: TiddlerFilesBridge | null = null;
let detachSourceListeners: (() => void) | null = null;
let snapshotTimer: number | null = null;
let snapshotInFlight: Promise<boolean> | null = null;
let reconcilingFolder = 0;
let changeGen = 0;
let savedGen = 0;
let renderingGen = -1;
const preCounted = new Map<string, any>();

function clearSnapshotTimer() {
    if (snapshotTimer !== null) {
        window.clearTimeout(snapshotTimer);
        snapshotTimer = null;
    }
}

async function sameFolder(a: FileSystemDirectoryHandle, b: FileSystemDirectoryHandle): Promise<boolean> {
    return a === b || (typeof a.isSameEntry === "function" && await a.isSameEntry(b).catch(() => false));
}

function maybeScheduleSnapshot() {
    if (!tiddlerFilesActive() || snapshotTimer !== null || changeGen <= savedGen) {
        return;
    }
    const ms = tiddlerFiles && typeof tiddlerFiles.snapshotIntervalMs === "function"
        ? tiddlerFiles.snapshotIntervalMs()
        : DEFAULT_SNAPSHOT_INTERVAL_MS;
    if (!(ms > 0)) {
        return;
    }
    snapshotTimer = window.setTimeout(() => {
        snapshotTimer = null;
        if (tiddlerFilesActive() && changeGen > savedGen) {
            void takeSnapshot(true);
        }
    }, ms);
}

function flushPendingWikiChanges() {
    if (!source || !tiddlerFiles) {
        return;
    }
    const { wiki } = source;
    const queued = (wiki as unknown as { changedTiddlers?: Record<string, unknown> }).changedTiddlers;
    if (!queued) {
        return;
    }
    let dirty = false;
    for (const title of Object.keys(queued)) {
        if (isPeerChange(title) || isShadowChange(queued[title])) {
            continue;
        }
        const current = wiki.getTiddler(title);
        if (preCounted.has(title) && preCounted.get(title) === current) {
            continue;
        }
        if (isSavedTiddler(title, current)) {
            preCounted.set(title, current);
            dirty = true;
        }
    }
    if (dirty) {
        changeGen++;
        maybeScheduleSnapshot();
    }
}

// Called by the saver when TiddlyWiki creates it. Without a saver, there is no folder.
export function provideWikiFolder(from: FolderSource) {
    if (detachSourceListeners) {
        detachSourceListeners();
        detachSourceListeners = null;
    }
    clearSnapshotTimer();
    source = from;
    cachedStorage = null;
    cachedWikiFile = null;
    snapshotInFlight = null;
    reconcilingFolder = 0;
    changeGen = 0;
    savedGen = 0;
    renderingGen = -1;
    preCounted.clear();

    const onChange = (changes: Record<string, unknown>) => {
        if (source !== from) {
            return;
        }
        try {
            // Also while they are not active, e.g. in an encrypted wiki: see changedSinceSave().
            if (!tiddlerFiles) {
                return;
            }
            let dirty = false;
            for (const title of Object.keys(changes)) {
                if (isPeerChange(title) || isShadowChange(changes[title])) {
                    continue;
                }
                const current = from.wiki.getTiddler(title);
                if (preCounted.has(title) && preCounted.get(title) === current) {
                    continue;
                }
                if (isSavedTiddler(title, current)) {
                    dirty = true;
                }
            }
            if (dirty) {
                changeGen++;
                maybeScheduleSnapshot();
            }
        } finally {
            preCounted.clear();
        }
    };
    from.wiki.addEventListener("change", onChange);

    const onVisibility = () => {
        if (source === from && window.document && window.document.visibilityState === "hidden" && tiddlerFilesActive()) {
            flushPendingWikiChanges();
            if (changeGen > savedGen) {
                void takeSnapshot(true);
            }
        }
    };
    const hasDoc = Boolean(window.document && typeof window.document.addEventListener === "function");
    if (hasDoc) {
        window.document.addEventListener("visibilitychange", onVisibility);
    }
    detachSourceListeners = () => {
        if (typeof from.wiki.removeEventListener === "function") {
            from.wiki.removeEventListener("change", onChange);
        }
        if (hasDoc && typeof window.document.removeEventListener === "function") {
            window.document.removeEventListener("visibilitychange", onVisibility);
        }
    };
}

// Registers (or clears) the tiddler-files plugin bridge. Returns a function that unregisters it.
export function registerTiddlerFiles(bridge: TiddlerFilesBridge | null): () => void {
    tiddlerFiles = bridge;
    clearSnapshotTimer();
    if (tiddlerFilesActive() && changeGen > savedGen) {
        maybeScheduleSnapshot();
    }
    return () => {
        if (tiddlerFiles === bridge) {
            tiddlerFiles = null;
            clearSnapshotTimer();
        }
    };
}

export function tiddlerFilesActive(): boolean {
    return Boolean(tiddlerFiles && tiddlerFiles.isActive());
}

export function inFilesBefore(title: string, tiddler: any, time: unknown): boolean {
    try {
        return Boolean(typeof time === "number" && tiddlerFilesActive() && tiddlerFiles && tiddlerFiles.writtenBefore
            && tiddlerFiles.writtenBefore(title, tiddler, time));
    } catch (err) {
        logDebug("Could not ask whether %o is in its file: %o", title, err);
        return false;
    }
}

export function hasFolderReadyHook(): boolean {
    return Boolean(tiddlerFilesActive() && tiddlerFiles && typeof tiddlerFiles.onFolderReady === "function");
}

export async function notifyFolderReady(picked: boolean): Promise<boolean> {
    const bridge = tiddlerFiles;
    if (!bridge || typeof bridge.onFolderReady !== "function") {
        return true;
    }
    return (await bridge.onFolderReady({ picked })) !== false;
}

export async function finishFolderReady(picked: boolean): Promise<void> {
    if (!source) {
        return;
    }
    const current = source;
    const { ensureLocation, checkFolderConflict, markFolderReady, failAction, saveNow } = current;
    if (!ensureLocation || !checkFolderConflict || !markFolderReady || !failAction || !saveNow) {
        return;
    }
    reconcilingFolder++;
    try {
        const location = picked && current.location() ? current.location()! : await ensureLocation();
        const conflict = await checkFolderConflict(location);
        if (conflict) {
            failAction(conflict);
            return;
        }
        const shouldSave = await notifyFolderReady(picked);
        await markFolderReady();
        const file = await location.fileHandle.getFile().catch(() => null);
        if (shouldSave || (file !== null && file.size === 0)) {
            saveNow();
        }
    } catch (err) {
        failAction(err);
    } finally {
        reconcilingFolder--;
    }
}

export async function finishFolderOrSave(picked: boolean, isDir: boolean, save: () => void): Promise<void> {
    if (hasFolderReadyHook() && isDir) {
        await finishFolderReady(picked);
        return;
    }
    save();
}

export async function isContentOnlySnapshot(baseline: Baseline, file: File): Promise<ContentOnly> {
    const bridge = tiddlerFiles;
    if (!bridge || !bridge.isActive() || !baseline.tiddlers || !(await wikiStorage())) {
        return false;
    }
    const parsed = await readSnapshotFile(file);
    if (!parsed) {
        return false;
    }
    const info = { html: parsed.html, base: baseline.tiddlers, theirs: parsed.tiddlers };
    if (typeof bridge.hasSnapshotConflict === "function") {
        return !bridge.hasSnapshotConflict(info);
    }
    const check = typeof bridge.isSnapshotOnly === "function"
        ? (tiddler: any, lookup?: (title: string) => any) => Boolean(bridge.isSnapshotOnly!(tiddler, lookup))
        : isSnapshotOnly;
    if (snapshotCodeDiffers(info.base, info.theirs, check)) {
        return false;
    }
    const own = typeof bridge.hasContentOfItsOwn === "function" && await bridge.hasContentOfItsOwn(info);
    return own === "yet" ? "not yet" : own === "files" ? "not in page" : !own;
}

// Marks content changed since the last HTML snapshot and starts the periodic snapshot timer.
export function markSnapshotDirty(): void {
    changeGen++;
    maybeScheduleSnapshot();
}

// For the tiddler files plugin: whether the wiki has changes that no save of its file had, e.g. what
// was typed while one was written. TiddlyWiki counts none with a sync adaptor. With `change`, a
// number that lastChange() gave: whether that one is not saved.
export function changedSinceSave(change = changeGen): boolean {
    return change > savedGen;
}

export const lastChange = (): number => changeGen;

// Renders and writes a snapshot via TiddlyWiki's saverHandler with method "autosave", so turning
// $:/config/AutoSave off also disables background snapshots until a manual save.
async function runSilentSnapshot(current: FolderSource): Promise<boolean> {
    const handler = typeof $tw !== "undefined" && $tw && $tw.saverHandler;
    const { armSnapshot, clearArmedSnapshot } = current;
    if (!handler || typeof handler.saveWiki !== "function" || !armSnapshot || !clearArmedSnapshot) {
        return false;
    }
    let resolveDone!: (ok: boolean) => void;
    const done = new Promise<boolean>(resolve => { resolveDone = resolve; });
    armSnapshot(resolveDone);
    let started = false;
    try {
        started = Boolean(handler.saveWiki({ method: "autosave", downloadType: "text/plain" }));
    } catch (err) {
        logDebug("Could not render snapshot: %o", err);
    } finally {
        clearArmedSnapshot(resolveDone);
    }
    if (!started) {
        resolveDone(false);
    }
    return done;
}

// Writes a background HTML snapshot now without ever opening a picker, prompt, modal or alert.
// Not after a save that failed: a plugin that calls this at each change of the saver's status
// would then try without end.
export function saveSnapshot(): Promise<boolean> {
    return takeSnapshot(false);
}

// `again`: also after a save that failed, on the timer and as the tab is hidden.
function takeSnapshot(again: boolean): Promise<boolean> {
    const current = source;
    const canTakeSnapshot = current && current.canTakeSnapshot;
    if (!current || !canTakeSnapshot || reconcilingFolder > 0) {
        return Promise.resolve(false);
    }
    flushPendingWikiChanges();
    if (!canTakeSnapshot(again)) {
        return Promise.resolve(false);
    }
    if (snapshotInFlight && changeGen <= renderingGen) {
        return snapshotInFlight;
    }
    const run = runSilentSnapshot(current).finally(() => {
        if (snapshotInFlight === run) {
            snapshotInFlight = null;
        }
    });
    snapshotInFlight = run;
    return run;
}

export function onSaverSaveStart(): number {
    flushPendingWikiChanges();
    renderingGen = changeGen;
    return changeGen;
}

export function onSaverSaveDone(genAtStart: number): void {
    savedGen = Math.max(savedGen, genAtStart);
    if (changeGen <= savedGen) {
        clearSnapshotTimer();
    } else {
        maybeScheduleSnapshot();
    }
}

export function onSaverPeerSaved(allLocalSaved: boolean): void {
    if (allLocalSaved) {
        savedGen = changeGen;
        clearSnapshotTimer();
    }
}

// On a user click: switches "Save to" from one file to the folder once picked, asks Chrome for
// permission on a remembered folder (or opens the folder picker when none is remembered or the
// current folder does not hold this wiki), and returns whether `wikiStorage()` is now available.
export async function askForWikiFolder(): Promise<boolean> {
    if (!source || !isEnabled(source.wiki)) {
        return false;
    }
    const current = source;
    if (await current.server().catch(() => null)) {
        return true;
    }
    if (!current.hasPickers || !current.allowAccess || !current.chooseFile) {
        return false;
    }
    const ready = async () => (await wikiStorage()) !== null && (!current.readyState || current.readyState());
    const previousStyle = getSaverStyle(current.wiki);
    if (!usesFolder(previousStyle)) {
        await current.chooseFile(SaverStyle.SingleFileFolder);
        if (current.idle) {
            await current.idle();
        }
        return ready();
    }
    const location = current.location();
    const skipRemembered = Boolean(current.askForLocation && current.askForLocation());
    const candidate = (location && location.dirHandle) || (skipRemembered ? null : await readRememberedHandle(current.wiki));
    const dir = candidate && candidate.kind === "directory" ? candidate as FileSystemDirectoryHandle : null;
    if (dir) {
        const granted = (await queryReadWrite(dir)) === "granted";
        if (!granted) {
            await current.allowAccess(dir, true);
            if (current.idle) {
                await current.idle();
            }
            return ready();
        }
        if (await wikiStorage()) {
            if (current.readyState && !current.readyState()) {
                await current.allowAccess(dir);
                if (current.idle) {
                    await current.idle();
                }
            }
            return ready();
        }
        // Chrome expires click user activation after ~5 s: open the directory picker right away
        // instead of waiting on folderExists(dir) first, and only mark the old folder gone if
        // picking fails or is cancelled.
        await current.chooseFile();
        if (current.idle) {
            await current.idle();
        }
        if (await ready()) {
            return true;
        }
        const activeLoc = current.location();
        if ((!activeLoc || activeLoc.dirHandle === dir) && !(await folderExists(dir))) {
            if (current.forgetGoneFolder) {
                await current.forgetGoneFolder(new SaveError(goneMessage(dir.name), undefined, "choose"));
            }
        }
        return false;
    }
    await current.chooseFile();
    if (current.idle) {
        await current.idle();
    }
    return ready();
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

// For the tiddler files plugin, which keeps no files on a WebDAV server: whether `storage`, from
// wikiStorage(), is on one.
export const storageOnWebDav = (storage: WikiStorage): Promise<boolean> => onWebDav(storage);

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
