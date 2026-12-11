/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/adaptor.js
type: application/javascript
module-type: syncadaptor

TiddlyWiki syncadaptor storing content tiddlers in tiddlers/ and drafts in drafts/ beside
the HTML snapshot, keeping code/settings in the snapshot and guarding against per-tiddler edits.

\*/

import {
    canReadFromFolder,
    deserializeTiddlerFile,
    hash128,
    isSnapshotOnlyTitle,
    isWikiEncrypted,
    serializeTiddler,
    tiddlerGroup,
    TiddlerGroup
} from "./format";
import {
    DraftRevisions,
    PendingBase,
    sameContent,
    showConflictAlert
} from "./conflicts";
import {
    clearSyncerEntry,
    expectedFromFile,
    getStore,
    getSyncer,
    readHeadManifest,
    readOrNull,
    setStore,
    storeIntoWiki,
    TiddlerFilesStore,
    TrackedFile,
    WikiStorage
} from "./store";

const {
    isPeerChange,
    markSnapshotDirty,
    registerTiddlerFiles,
    saveSnapshot,
    wikiStorage,
    withWikiSaveLock
} = require("$:/plugins/slaymaker1907/browser-nativesaver/folder.js");

const ENABLED_CONFIG = "$:/config/nativesaver-tiddlers/enabled";
const SAVER_SETTINGS = "$:/plugins/slaymaker1907/browser-nativesaver/settings-data";
const SAVER_STATUS = "$:/temp/plugins/slaymaker1907/browser-nativesaver/status";
const PROBE_PATH = "tiddlers/probe.tid";

export function isPluginEnabled(wiki: any): boolean {
    return !wiki || wiki.getTiddlerText(ENABLED_CONFIG, "yes").trim() !== "no";
}

export class TiddlerFilesAdaptor {
    public readonly name = "nativesaver-tiddlers";
    public readonly supportsLazyLoading = false;
    private readonly wiki: any;
    private readonly store: TiddlerFilesStore;
    private readonly draftRevisions = new DraftRevisions();
    private readonly knownGroups = new Map<string, TiddlerGroup>();
    private readonly peerChanges = new Map<string, number>();
    private readonly peerDeletes = new Set<string>();
    private readonly writableCache = new WeakMap<object, boolean>();
    private storage: WikiStorage | null = null;
    private storageReady = false;
    private modeApplicable = true;
    private pendingSnapshot = false;
    private reconciledConflicts = false;
    private reconciledStorage: WikiStorage | null = null;
    private refreshPromise: Promise<void> | null = null;
    private refreshQueued = false;
    private unregisterFolder: (() => void) | null = null;
    private changeListener: ((changes: Record<string, any>) => void) | null = null;
    private destroyed = false;

    constructor(options: { wiki: any }) {
        this.wiki = options.wiki;
        const existing = getStore(this.wiki);
        this.store = existing || new TiddlerFilesStore(this.wiki);
        setStore(this.wiki, this.store);
        this.store.setActiveCheck(() => this.isActive());

        const manifest = readHeadManifest();
        if (manifest) {
            this.store.seedFromManifest(manifest);
        }
        this.seedKnownGroups();
        this.draftRevisions.seedExisting(this.wiki, title => this.store.getHash("tiddlers", title));

        this.unregisterFolder = registerTiddlerFiles({
            isActive: () => this.isActive(),
            isSnapshotOnly: isSnapshotOnlyTitle,
            onFolderReady: () => this.onStorageGranted()
        });

        this.changeListener = changes => this.onWikiChange(changes);
        this.wiki.addEventListener("change", this.changeListener);
        void this.refreshStorage();
    }

    destroy() {
        this.destroyed = true;
        if (this.unregisterFolder) {
            this.unregisterFolder();
            this.unregisterFolder = null;
        }
        if (this.changeListener && typeof this.wiki.removeEventListener === "function") {
            this.wiki.removeEventListener("change", this.changeListener);
            this.changeListener = null;
        }
        this.store.destroy();
    }

    private seedKnownGroups() {
        this.wiki.each((tiddler: any, title: string) => {
            this.knownGroups.set(title, tiddlerGroup(tiddler, name => this.wiki.getTiddler(name)));
        });
    }

    private onWikiChange(changes: Record<string, any>) {
        if (this.destroyed) {
            return;
        }
        this.draftRevisions.observeChanges(changes, this.wiki, title => this.store.getHash("tiddlers", title));
        for (const title of Object.keys(changes)) {
            if (!changes[title] || !changes[title].deleted) {
                const tiddler = this.wiki.getTiddler(title);
                if (tiddler) {
                    this.knownGroups.set(title, tiddlerGroup(tiddler, name => this.wiki.getTiddler(name)));
                }
            }
            if (isPeerChange(title)) {
                if (changes[title] && changes[title].deleted) {
                    this.peerDeletes.add(title);
                    this.peerChanges.delete(title);
                } else {
                    const count = typeof this.wiki.getChangeCount === "function" ? this.wiki.getChangeCount(title) : 0;
                    this.peerChanges.set(title, count);
                    this.peerDeletes.delete(title);
                }
            } else {
                this.peerChanges.delete(title);
                this.peerDeletes.delete(title);
            }
        }
        if (changes[SAVER_STATUS] || changes[SAVER_SETTINGS] || changes[ENABLED_CONFIG] || changes["$:/isEncrypted"]) {
            void this.refreshStorage();
        }
    }

    isActive(): boolean {
        if (this.destroyed || !isPluginEnabled(this.wiki) || isWikiEncrypted(this.wiki)) {
            return false;
        }
        return this.modeApplicable;
    }

    isReady(): boolean {
        if (!this.isActive()) {
            return true;
        }
        if (!this.storageReady && !this.refreshPromise) {
            void this.refreshStorage();
        }
        return this.storageReady;
    }

    getTiddlerInfo(tiddler: any): Record<string, any> {
        const title = tiddler && tiddler.fields && tiddler.fields.title;
        if (!title) {
            return {};
        }
        const folder = tiddler.fields["draft.of"] !== undefined ? "drafts" : "tiddlers";
        const tracked = this.store.get(folder, title);
        return tracked ? { file: tracked.file } : {};
    }

    getTiddlerRevision(title: string): string | undefined {
        const hash = this.store.getHash("tiddlers", title) || this.store.getHash("drafts", title);
        return hash === null ? undefined : hash;
    }

    private saverInSingleFileMode(): boolean {
        const settings = this.wiki.getTiddler(SAVER_SETTINGS);
        const style = settings && settings.fields ? settings.fields["save-style"] : "single-file";
        const status = this.wiki.getTiddler(SAVER_STATUS);
        if (!status || !status.fields || !status.fields.state) {
            return false;
        }
        if (status.fields.server === "yes") {
            return false;
        }
        return style === "single-file" || status.fields.state === "unsupported";
    }

    private async checkCanWrite(storage: WikiStorage): Promise<boolean> {
        const cached = this.writableCache.get(storage);
        if (cached !== undefined) {
            return cached;
        }
        const ok = await storage.canWrite(PROBE_PATH).catch(() => false);
        this.writableCache.set(storage, ok);
        return ok;
    }

    private async onStorageGranted(): Promise<boolean> {
        await this.refreshStorage(true);
        const shouldSave = this.pendingSnapshot || this.reconciledConflicts;
        this.pendingSnapshot = false;
        this.reconciledConflicts = false;
        return shouldSave;
    }

    private refreshStorage(force = false): Promise<void> {
        if (this.destroyed) {
            return Promise.resolve();
        }
        if (this.refreshPromise && !force) {
            this.refreshQueued = true;
            return this.refreshPromise;
        }
        const run = async () => {
            do {
                this.refreshQueued = false;
                await this.probeStorage();
            } while (this.refreshQueued && !this.destroyed);
        };
        const current = (this.refreshPromise || Promise.resolve()).then(run, run);
        this.refreshPromise = current;
        return current.finally(() => {
            if (this.refreshPromise === current) {
                this.refreshPromise = null;
            }
        });
    }

    private async probeStorage() {
        if (!isPluginEnabled(this.wiki) || isWikiEncrypted(this.wiki)) {
            this.storage = null;
            this.storageReady = false;
            this.modeApplicable = false;
            this.flushSyncer();
            return;
        }
        const nextStorage: WikiStorage | null = await wikiStorage().catch(() => null);
        if (!nextStorage) {
            this.storage = null;
            this.storageReady = false;
            this.modeApplicable = !this.saverInSingleFileMode();
            if (!this.modeApplicable) {
                this.flushSyncer();
            }
            return;
        }
        const canWrite = await this.checkCanWrite(nextStorage);
        if (!canWrite) {
            this.storage = null;
            this.storageReady = false;
            this.modeApplicable = false;
            this.flushSyncer();
            return;
        }
        this.modeApplicable = true;
        if (this.reconciledStorage !== nextStorage) {
            const created: string[] = await withWikiSaveLock(() => this.store.reconcileSyncToolConflicts(
                nextStorage,
                fields => storeIntoWiki(this.wiki, fields)
            ));
            if (created.length > 0) {
                this.reconciledConflicts = true;
            }
            this.reconciledStorage = nextStorage;
        }
        this.storage = nextStorage;
        this.storageReady = true;
        this.flushSyncer();
    }

    private flushSyncer() {
        const syncer = getSyncer(this.wiki);
        if (syncer && typeof syncer.processTaskQueue === "function") {
            syncer.processTaskQueue();
        }
    }

    private triggerCodeSnapshot() {
        markSnapshotDirty();
        void saveSnapshot().then((saved: boolean) => {
            this.pendingSnapshot = !saved;
        });
    }

    private fallbackSingleFileSave() {
        const handler = typeof $tw !== "undefined" && $tw.saverHandler;
        if (!handler || typeof handler.saveWiki !== "function") {
            return;
        }
        if (!handler.saveWiki({ method: "autosave", downloadType: "text/plain" })) {
            handler.numChanges = (handler.numChanges || 0) + 1;
            if (typeof handler.updateDirtyStatus === "function") {
                handler.updateDirtyStatus();
            }
        }
    }

    saveTiddler(tiddler: any, callback: (err: any, adaptorInfo?: any, revision?: string) => void) {
        const title: string = tiddler && tiddler.fields && tiddler.fields.title;
        const group = tiddlerGroup(tiddler, name => this.wiki.getTiddler(name));
        this.knownGroups.set(title, group);

        if (group === "ephemeral") {
            callback(null);
            return;
        }
        if (group === "code" || group === "draft-of-code") {
            if (this.isActive()) {
                this.triggerCodeSnapshot();
            } else {
                this.fallbackSingleFileSave();
            }
            callback(null);
            return;
        }
        if (!this.isActive()) {
            this.draftRevisions.consumeForSave(title);
            this.fallbackSingleFileSave();
            callback(null);
            return;
        }
        const changeCount = typeof this.wiki.getChangeCount === "function" ? this.wiki.getChangeCount(title) : 0;
        if (group === "content" && (isPeerChange(title) || this.peerChanges.get(title) === changeCount)) {
            this.peerChanges.delete(title);
            this.draftRevisions.consumeForSave(title);
            callback(null, this.getTiddlerInfo(tiddler), this.getTiddlerRevision(title));
            return;
        }
        const storage = this.storage;
        if (!storage) {
            callback(new Error("Storage is not ready"));
            return;
        }

        const draftBase = group === "content" ? this.draftRevisions.consumeForSave(title) : null;
        this.runSave(storage, group, tiddler, draftBase, callback);
    }

    private runSave(
        storage: WikiStorage,
        group: "draft" | "content",
        tiddler: any,
        draftBase: PendingBase | null,
        callback: (err: any, adaptorInfo?: any, revision?: string) => void
    ) {
        const title: string = tiddler.fields.title;
        let finishAfterCallback: (() => void) | null = null;
        let resultInfo: Record<string, any> = {};
        let resultRev = "";

        withWikiSaveLock(async () => {
            if (group === "draft") {
                const { extension, text } = serializeTiddler(tiddler);
                const { file, previousFile } = this.store.allocateFile("drafts", title, extension);
                const entry = await storage.put(`drafts/${file}`, text);
                const hash = await hash128(text);
                this.store.recordWritten("drafts", { file, title, size: entry.size, mtime: entry.lastModified, hash, etag: entry.etag });
                if (previousFile && previousFile !== file) {
                    await storage.delete(`drafts/${previousFile}`).catch(() => {});
                }
                resultInfo = { file };
                resultRev = hash;
                return;
            }

            const { extension, text } = serializeTiddler(tiddler);
            const hash = await hash128(text);
            const tracked = this.store.get("tiddlers", title);
            const baseKnown = draftBase ? draftBase.tracked : Boolean(tracked);
            const expectedHash = draftBase ? draftBase.baseHash : (tracked ? tracked.hash : null);
            const { file } = this.store.allocateFile("tiddlers", title, extension);
            const checkFile = (tracked && tracked.file) || file;

            for (let attempt = 0; attempt < 2; attempt++) {
                const diskFile = await readOrNull(storage, `tiddlers/${checkFile}`);
                if (!diskFile) {
                    if (baseKnown && expectedHash !== null) {
                        const copy = await this.store.writeConflictCopy(storage, tiddler, `"${title}" was deleted elsewhere; saved your edits as a conflict copy.`);
                        this.store.recordDeleted("tiddlers", title);
                        storeIntoWiki(this.wiki, copy.getFieldStrings());
                        finishAfterCallback = () => {
                            clearSyncerEntry(this.wiki, title);
                            this.wiki.deleteTiddler(title);
                        };
                        return;
                    }
                    try {
                        const created = await storage.put(`tiddlers/${file}`, text, null);
                        this.store.recordWritten("tiddlers", { file, title, size: created.size, mtime: created.lastModified, hash, etag: created.etag });
                        resultInfo = { file };
                        resultRev = hash;
                        return;
                    } catch (err: any) {
                        if (err && err.name === "ConflictError" && attempt === 0) {
                            continue;
                        }
                        throw err;
                    }
                }

                const diskHash = await hash128(new Uint8Array(await diskFile.arrayBuffer()));
                const matchesBase = expectedHash !== null && diskHash === expectedHash;
                const diskTiddler = matchesBase ? null : deserializeTiddlerFile(checkFile, await diskFile.text());
                const validDisk = diskTiddler && canReadFromFolder(diskTiddler, "tiddlers") ? diskTiddler : null;

                if (matchesBase || (validDisk && sameContent(validDisk, tiddler))) {
                    const expected = expectedFromFile(diskFile, diskHash);
                    try {
                        if (checkFile !== file) {
                            const created = await storage.put(`tiddlers/${file}`, text, null);
                            this.store.recordWritten("tiddlers", { file, title, size: created.size, mtime: created.lastModified, hash, etag: created.etag });
                            await storage.delete(`tiddlers/${checkFile}`, expected).catch(() => {});
                        } else {
                            const updated = await storage.put(`tiddlers/${file}`, text, expected);
                            this.store.recordWritten("tiddlers", { file, title, size: updated.size, mtime: updated.lastModified, hash, etag: updated.etag });
                        }
                        resultInfo = { file };
                        resultRev = hash;
                        return;
                    } catch (err: any) {
                        if (err && err.name === "ConflictError" && attempt === 0) {
                            continue;
                        }
                        throw err;
                    }
                }

                const copy = await this.store.writeConflictCopy(storage, tiddler, `"${title}" was modified elsewhere; saved your edits as a conflict copy.`);
                const trackedDisk: TrackedFile = { file: checkFile, title, size: diskFile.size, mtime: diskFile.lastModified, hash: diskHash, etag: diskFile.etag };
                this.store.recordWritten("tiddlers", trackedDisk, false);
                storeIntoWiki(this.wiki, copy.getFieldStrings());
                resultInfo = { file: checkFile };
                resultRev = diskHash;
                if (validDisk) {
                    finishAfterCallback = () => storeIntoWiki(this.wiki, validDisk.getFieldStrings());
                }
                return;
            }
        }).then(() => {
            callback(null, resultInfo, resultRev);
            if (finishAfterCallback) {
                finishAfterCallback();
            }
        }, (err: any) => callback(err));
    }

    private deletedGroup(title: string): TiddlerGroup {
        const known = this.knownGroups.get(title);
        if (known) {
            this.knownGroups.delete(title);
            return known;
        }
        if (this.store.get("drafts", title)) {
            return "draft";
        }
        if (this.store.get("tiddlers", title)) {
            return "content";
        }
        return tiddlerGroup({ title });
    }

    deleteTiddler(title: string, callback: (err: any) => void) {
        const group = this.deletedGroup(title);
        if (group === "ephemeral") {
            callback(null);
            return;
        }
        if (group === "code" || group === "draft-of-code") {
            if (this.isActive()) {
                this.triggerCodeSnapshot();
            } else {
                this.fallbackSingleFileSave();
            }
            callback(null);
            return;
        }
        if (!this.isActive()) {
            this.draftRevisions.consumeForDelete(title);
            this.fallbackSingleFileSave();
            callback(null);
            return;
        }
        if (group === "content" && (isPeerChange(title) || this.peerDeletes.has(title))) {
            this.peerDeletes.delete(title);
            this.draftRevisions.consumeForDelete(title);
            callback(null);
            return;
        }
        const storage = this.storage;
        if (!storage) {
            callback(new Error("Storage is not ready"));
            return;
        }
        const draftDelete = group === "content" ? this.draftRevisions.consumeForDelete(title) : null;
        this.runDelete(storage, group, title, draftDelete, callback);
    }

    private runDelete(
        storage: WikiStorage,
        group: "draft" | "content",
        title: string,
        draftDelete: PendingBase | null,
        callback: (err: any) => void
    ) {
        let restoreAfterCallback: (() => void) | null = null;
        withWikiSaveLock(async () => {
            if (group === "draft") {
                const tracked = this.store.get("drafts", title);
                if (tracked) {
                    await storage.delete(`drafts/${tracked.file}`).catch(err => {
                        if (!err || err.name !== "NotFoundError") {
                            throw err;
                        }
                    });
                    this.store.recordDeleted("drafts", title);
                }
                return;
            }

            const tracked = this.store.get("tiddlers", title);
            if (!tracked) {
                this.store.recordDeleted("tiddlers", title);
                return;
            }
            const expectedHash = draftDelete ? draftDelete.baseHash : tracked.hash;
            for (let attempt = 0; attempt < 2; attempt++) {
                const diskFile = await readOrNull(storage, `tiddlers/${tracked.file}`);
                if (!diskFile) {
                    this.store.recordDeleted("tiddlers", title);
                    return;
                }
                const diskHash = await hash128(new Uint8Array(await diskFile.arrayBuffer()));
                if (expectedHash === null || diskHash === expectedHash) {
                    try {
                        await storage.delete(`tiddlers/${tracked.file}`, expectedFromFile(diskFile, diskHash));
                        this.store.recordDeleted("tiddlers", title);
                        return;
                    } catch (err: any) {
                        if (err && err.name === "NotFoundError") {
                            this.store.recordDeleted("tiddlers", title);
                            return;
                        }
                        if (err && err.name === "ConflictError" && attempt === 0) {
                            continue;
                        }
                        throw err;
                    }
                }
                const diskTiddler = deserializeTiddlerFile(tracked.file, await diskFile.text());
                this.store.recordWritten("tiddlers", {
                    file: tracked.file,
                    title,
                    size: diskFile.size,
                    mtime: diskFile.lastModified,
                    hash: diskHash,
                    etag: diskFile.etag
                }, false);
                showConflictAlert(this.wiki, `"${title}" was modified elsewhere before deletion; restored disk version.`);
                if (diskTiddler && canReadFromFolder(diskTiddler, "tiddlers")) {
                    restoreAfterCallback = () => storeIntoWiki(this.wiki, diskTiddler.getFieldStrings());
                }
                return;
            }
        }).then(() => {
            callback(null);
            if (restoreAfterCallback) {
                restoreAfterCallback();
            }
        }, (err: any) => callback(err));
    }
}

export const adaptorClass = typeof $tw !== "undefined" && $tw.browser && isPluginEnabled($tw.wiki)
    ? TiddlerFilesAdaptor
    : undefined;
