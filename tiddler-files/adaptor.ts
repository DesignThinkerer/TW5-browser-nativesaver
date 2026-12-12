/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/adaptor.js
type: application/javascript
module-type: syncadaptor

TiddlyWiki syncadaptor storing content tiddlers in tiddlers/ and drafts in drafts/ beside
the HTML snapshot, keeping code/settings in the snapshot and guarding against per-tiddler edits.

\*/

import { canReadFromFolder, deserializeTiddlerFile, hash128, hasSaver, isSnapshotOnlyTiddler, isWikiEncrypted, serializeTiddler, TiddlerFilesManifest, tiddlerGroup, TiddlerGroup } from "./format";
import { canAwaitFolderStorage, DraftRevisions, FallbackCoordinator, matchesDiskBase, PendingBase, sameContent, SAVER_SETTINGS, SAVER_STATUS, showConflictAlert } from "./conflicts";
import { consumePrebootHandoff, PrebootHandoff } from "./open";
import { prebootDraftBaseLookup, reconcileOpening } from "./reconcile";
import { deleteContentFile } from "./remove";
import { ENABLED_CONFIG, FilesState, isPluginEnabled, pendingChanges, saveToFolder, writeState } from "./switch";
import { clearSyncerEntry, expectedFromFile, getStore, getSyncer, readBytesAndText, readHeadManifest, readOrNull, setStore, storeIntoWiki, TiddlerFilesStore, WikiStorage } from "./store";

const folderApi = (() => {
    try { return hasSaver ? require("$:/plugins/slaymaker1907/browser-nativesaver/folder.js") : null; } catch { return null; }
})();
const { isPeerChange, markSnapshotDirty, registerTiddlerFiles, saveSnapshot, wikiStorage, withWikiSaveLock } = folderApi || {
    isPeerChange: () => false, markSnapshotDirty: () => {}, registerTiddlerFiles: () => () => {},
    saveSnapshot: async () => false, wikiStorage: async () => null, withWikiSaveLock: <T>(run: () => Promise<T>) => run()
};

const PROBE_PATH = "tiddlers/probe.tid";

export class TiddlerFilesAdaptor {
    public readonly name = "nativesaver-tiddlers";
    public readonly supportsLazyLoading = false;
    private readonly wiki: any;
    private readonly store: TiddlerFilesStore;
    private readonly draftRevisions = new DraftRevisions();
    private readonly knownGroups = new Map<string, TiddlerGroup>();
    private readonly initialTiddlers = new Map<string, any>();
    private readonly initialDrafts = new Map<string, any>();
    private readonly peerChanges = new Map<string, number>();
    private readonly peerDeletes = new Set<string>();
    private readonly missed = new Set<string>();
    private readonly writableCache = new WeakMap<object, boolean>();
    private readonly fallback: FallbackCoordinator;
    private preboot: PrebootHandoff | null = null;
    private bootManifest: TiddlerFilesManifest | null = null;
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
    private first = false;
    private off = false;

    constructor(options: { wiki: any }) {
        this.wiki = options.wiki;
        this.store = getStore(this.wiki) || new TiddlerFilesStore(this.wiki);
        setStore(this.wiki, this.store);
        this.store.setActiveCheck(() => this.isActive());
        this.fallback = new FallbackCoordinator(this.wiki, () => this.isActive(), () => this.destroyed);

        this.preboot = consumePrebootHandoff();
        this.bootManifest = this.preboot ? this.preboot.manifest : readHeadManifest();
        this.first = !this.bootManifest;
        if (this.first) {
            saveToFolder(this.wiki);
        }
        this.modeApplicable = canAwaitFolderStorage(this.wiki);
        if (this.preboot && this.preboot.appliedInBoot) {
            this.store.resetTracked("tiddlers", this.preboot.trackedTiddlers || [], this.preboot.scan.tiddlers.map(e => e.name));
            this.store.resetTracked("drafts", this.preboot.trackedDrafts || [], this.preboot.scan.drafts.map(e => e.name));
        } else if (this.bootManifest) {
            this.store.seedFromManifest(this.bootManifest);
        }
        this.seedKnownGroups();
        this.draftRevisions.seedExisting(
            this.wiki,
            title => this.store.getHash("tiddlers", title),
            title => Boolean(this.store.get("tiddlers", title)),
            prebootDraftBaseLookup(this.preboot)
        );

        this.unregisterFolder = registerTiddlerFiles({
            isActive: () => this.isActive(),
            isSnapshotOnly: (tiddler: any, lookup?: (title: string) => any) =>
                isSnapshotOnlyTiddler(tiddler, lookup || ((name: string) => this.wiki.getTiddler(name))),
            onFolderReady: () => this.onStorageGranted()
        });
        this.changeListener = changes => this.onWikiChange(changes);
        this.wiki.addEventListener("change", this.changeListener);
        if (typeof $tw !== "undefined" && typeof $tw.addUnloadTask === "function") {
            $tw.addUnloadTask((event: any) => this.fallback.unloadWarning(event));
        }
        void this.refreshStorage();
    }

    destroy() {
        this.destroyed = true;
        this.fallback.clearDirty();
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
            const group = tiddlerGroup(tiddler, name => this.wiki.getTiddler(name));
            this.knownGroups.set(title, group);
            if (!this.preboot || this.preboot.appliedInBoot) {
                if (group === "content") {
                    this.initialTiddlers.set(title, tiddler);
                } else if (group === "draft") {
                    this.initialDrafts.set(title, tiddler);
                }
            }
        });
        if (this.preboot && !this.preboot.appliedInBoot) {
            this.preboot.snapshotTiddlers.forEach((t, title) => this.initialTiddlers.set(title, t));
            this.preboot.snapshotDrafts.forEach((t, title) => this.initialDrafts.set(title, t));
        }
    }

    private onWikiChange(changes: Record<string, any>) {
        if (this.destroyed) {
            return;
        }
        this.draftRevisions.observeChanges(
            changes,
            this.wiki,
            title => this.store.getHash("tiddlers", title),
            title => Boolean(this.store.get("tiddlers", title))
        );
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
        if (changes[SAVER_STATUS]) {
            this.fallback.onStatusChange();
        }
        if (changes[ENABLED_CONFIG] && !this.off && !isPluginEnabled(this.wiki)) {
            this.turnOff();
        }
        if (changes[SAVER_STATUS] || changes[SAVER_SETTINGS] || changes[ENABLED_CONFIG] || changes["$:/isEncrypted"]) {
            void this.refreshStorage();
        }
    }

    isActive(): boolean {
        if (this.destroyed || this.off || !isPluginEnabled(this.wiki) || isWikiEncrypted(this.wiki)) {
            return false;
        }
        return this.modeApplicable;
    }

    // Turned off in the settings: the edits the syncer still holds go to their files, and the
    // wiki is one file from then on, until it is opened again with tiddler files turned on.
    private turnOff() {
        const storage = this.storageReady ? this.storage : null;
        this.off = true;
        if (storage) {
            const { saves, deletes } = pendingChanges(this.wiki);
            for (const tiddler of saves) {
                const title: string = tiddler.fields.title;
                const draft = tiddler.fields["draft.of"] !== undefined;
                this.runSave(storage, draft ? "draft" : "content", tiddler, draft ? null : this.draftRevisions.consumeForSave(title), () => {});
            }
            for (const title of deletes) {
                if (this.store.get("drafts", title)) {
                    this.runDelete(storage, "draft", title, null, () => {});
                } else if (this.store.get("tiddlers", title)) {
                    this.runDelete(storage, "content", title, this.draftRevisions.consumeForDelete(title), () => {});
                }
            }
        }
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

    private leaveStorage(applicable: boolean, state: FilesState) {
        this.storage = null;
        this.storageReady = false;
        this.reconciledStorage = null;
        this.modeApplicable = applicable;
        writeState(this.wiki, state);
        if (!applicable) {
            this.flushSyncer();
        }
    }

    private async probeStorage() {
        if (this.off || !isPluginEnabled(this.wiki)) {
            this.leaveStorage(false, "off");
            return;
        }
        if (isWikiEncrypted(this.wiki)) {
            this.leaveStorage(false, "password");
            return;
        }
        const nextStorage: WikiStorage | null = await wikiStorage().catch(() => null);
        if (!nextStorage) {
            this.leaveStorage(canAwaitFolderStorage(this.wiki), "wait");
            return;
        }
        const canWrite = await this.checkCanWrite(nextStorage);
        if (!canWrite) {
            this.leaveStorage(false, "refused");
            return;
        }
        this.modeApplicable = true;
        let firstFiles = false;
        if (this.reconciledStorage !== nextStorage) {
            this.missed.forEach(title => clearSyncerEntry(this.wiki, title));
            this.missed.clear();
            let reconciled;
            try {
                reconciled = await withWikiSaveLock(() => reconcileOpening({
                    wiki: this.wiki, store: this.store, storage: nextStorage, manifest: this.bootManifest,
                    snapshotTiddlers: new Map(this.initialTiddlers), snapshotDrafts: new Map(this.initialDrafts),
                    preboot: this.preboot, storeInWiki: fields => storeIntoWiki(this.wiki, fields),
                    deleteFromWiki: title => this.wiki.deleteTiddler(title),
                    hasOpenDraft: title => this.draftRevisions.hasActiveDraftFor(title), first: this.first
                }));
            } catch (_err) {
                this.writableCache.set(nextStorage, false);
                this.leaveStorage(false, "refused");
                return;
            }
            this.preboot = null;
            this.bootManifest = null;
            firstFiles = this.first && reconciled.needsSnapshot;
            this.first = false;
            this.draftRevisions.refreshBaseHashes(title => this.store.getHash("tiddlers", title));
            if (reconciled.changedTitles.length > 0 || reconciled.needsSnapshot) {
                this.reconciledConflicts = true;
                markSnapshotDirty();
            }
            this.reconciledStorage = nextStorage;
        }
        this.storage = nextStorage;
        this.storageReady = true;
        writeState(this.wiki, "yes");
        this.fallback.clearDirty();
        if (firstFiles) {
            void saveSnapshot();
        }
        this.flushSyncer();
    }

    private flushSyncer() {
        const syncer = getSyncer(this.wiki);
        if (syncer && typeof syncer.processTaskQueue === "function") {
            syncer.processTaskQueue();
        }
    }

    private triggerCodeSnapshot() {
        this.fallback.triggerCodeSnapshot(saveSnapshot, saved => {
            this.pendingSnapshot = !saved;
        });
    }

    saveTiddler(tiddler: any, callback: (err: any, adaptorInfo?: any, revision?: string) => void) {
        const title: string = tiddler && tiddler.fields && tiddler.fields.title;
        const group = tiddlerGroup(tiddler, name => this.wiki.getTiddler(name));
        this.knownGroups.set(title, group);

        if (group === "ephemeral") {
            this.fallback.preserveDirtyDom();
            callback(null);
            return;
        }
        if (group === "code" || group === "draft-of-code") {
            if (this.isActive()) {
                this.triggerCodeSnapshot();
            } else {
                this.fallback.queueSave(group === "code");
            }
            callback(null);
            return;
        }
        if (!this.isActive()) {
            this.missed.add(title);
            this.draftRevisions.consumeForSave(title);
            this.fallback.queueSave(group !== "draft");
            callback(null);
            return;
        }
        const changeCount = typeof this.wiki.getChangeCount === "function" ? this.wiki.getChangeCount(title) : 0;
        if (group === "content" && (isPeerChange(title) || this.peerChanges.get(title) === changeCount)) {
            this.peerChanges.delete(title);
            this.initialTiddlers.delete(title);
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
                const saved = await this.store.saveDraft(storage, tiddler);
                resultInfo = { file: saved.file };
                resultRev = saved.revision;
                return;
            }

            const { extension, text } = serializeTiddler(tiddler);
            const hash = await hash128(text);
            const tracked = this.store.get("tiddlers", title);
            const baseKnown = draftBase ? draftBase.tracked : Boolean(tracked);
            const expectedHash = draftBase ? draftBase.baseHash : (tracked ? tracked.hash : null);
            const baseTiddler = draftBase ? draftBase.baseTiddler : (this.initialTiddlers.get(title) || null);
            let trackedFile = tracked ? tracked.file : null;
            this.initialTiddlers.delete(title);

            for (let attempt = 0; attempt < 8; attempt++) {
                const { file } = this.store.allocateFile("tiddlers", title, extension);
                const checkFile = trackedFile || file;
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
                        if (err && err.name === "ConflictError") {
                            const kind = await this.store.claimCollisionOrTrack(storage, "tiddlers", file, title);
                            trackedFile = kind === "same" ? file : null;
                            continue;
                        }
                        throw err;
                    }
                }

                const { bytes, text: diskText } = await readBytesAndText(diskFile);
                const diskHash = await hash128(bytes);
                const diskTiddler = deserializeTiddlerFile(checkFile, diskText);
                const parsedValid = diskTiddler && canReadFromFolder(diskTiddler, "tiddlers") ? diskTiddler : null;

                if (!parsedValid || parsedValid.fields.title !== title) {
                    this.store.rememberDiskFile("tiddlers", checkFile);
                    if (trackedFile && baseKnown && expectedHash !== null) {
                        const copy = await this.store.writeConflictCopy(storage, tiddler, `"${title}" was replaced elsewhere; saved your edits as a conflict copy.`);
                        this.store.recordDeleted("tiddlers", title);
                        storeIntoWiki(this.wiki, copy.getFieldStrings());
                        finishAfterCallback = () => {
                            clearSyncerEntry(this.wiki, title);
                            this.wiki.deleteTiddler(title);
                            if (parsedValid && !this.wiki.tiddlerExists(parsedValid.fields.title)) {
                                storeIntoWiki(this.wiki, parsedValid.getFieldStrings());
                            }
                        };
                        return;
                    }
                    trackedFile = null;
                    continue;
                }

                const matchesBase = matchesDiskBase(tracked, expectedHash, baseTiddler, diskHash, diskFile.size, diskFile.lastModified, parsedValid);
                if (matchesBase || sameContent(parsedValid, tiddler)) {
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
                        if (err && err.name === "ConflictError") {
                            if (checkFile !== file && await this.store.claimCollisionOrTrack(storage, "tiddlers", file, title) === "same") {
                                trackedFile = file;
                            }
                            continue;
                        }
                        throw err;
                    }
                }

                const copy = await this.store.writeConflictCopy(storage, tiddler, `"${title}" was modified elsewhere; saved your edits as a conflict copy.`);
                this.store.recordWritten("tiddlers", { file: checkFile, title, size: diskFile.size, mtime: diskFile.lastModified, hash: diskHash, etag: diskFile.etag });
                storeIntoWiki(this.wiki, copy.getFieldStrings());
                resultInfo = { file: checkFile };
                resultRev = diskHash;
                finishAfterCallback = () => storeIntoWiki(this.wiki, parsedValid.getFieldStrings());
                return;
            }
            throw new Error(`Could not save "${title}" cleanly after resolving collisions.`);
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
            this.fallback.preserveDirtyDom();
            callback(null);
            return;
        }
        if (group === "code" || group === "draft-of-code") {
            if (this.isActive()) {
                this.triggerCodeSnapshot();
            } else {
                this.fallback.queueSave(group === "code");
            }
            callback(null);
            return;
        }
        if (!this.isActive()) {
            this.draftRevisions.consumeForDelete(title);
            this.fallback.queueSave(group !== "draft");
            callback(null);
            return;
        }
        if (group === "content" && (isPeerChange(title) || this.peerDeletes.has(title))) {
            this.peerDeletes.delete(title);
            this.initialTiddlers.delete(title);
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

    private runDelete(storage: WikiStorage, group: "draft" | "content", title: string, draftDelete: PendingBase | null, callback: (err: any) => void) {
        withWikiSaveLock(async () => {
            if (group === "draft") {
                await this.store.deleteDraft(storage, title);
                return null;
            }
            const baseTiddler = draftDelete ? draftDelete.baseTiddler : (this.initialTiddlers.get(title) || null);
            this.initialTiddlers.delete(title);
            return deleteContentFile(this.wiki, this.store, storage, title, draftDelete, baseTiddler);
        }).then((restore: (() => void) | null) => {
            callback(null);
            if (restore) {
                restore();
            }
        }, (err: any) => callback(err));
    }
}

// For a browser, with a Native Saver that knows tiddler files, and the setting selected as the wiki opens.
const canRun = typeof $tw !== "undefined" && $tw.browser && folderApi && typeof folderApi.registerTiddlerFiles === "function";
export const adaptorClass = canRun && isPluginEnabled($tw.wiki) ? TiddlerFilesAdaptor : undefined;
