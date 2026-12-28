/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/adaptor.js
type: application/javascript
module-type: syncadaptor

TiddlyWiki syncadaptor storing content tiddlers in tiddlers/ and drafts in drafts/ beside
the HTML snapshot, keeping code/settings in the snapshot and guarding against per-tiddler edits.

\*/

import { hasSaver, isSnapshotOnlyTiddler, isWikiEncrypted, NodeFolderError, TiddlerFilesManifest, tiddlerGroup, TiddlerGroup } from "./format";
import { canAwaitFolderStorage, DraftRevisions, FallbackCoordinator, PendingBase, SAVER_SETTINGS, SAVER_STATUS } from "./conflicts";
import { FolderChoice, openWithoutManifest, stopAsking } from "./adopt";
import { backupMark, consumePrebootHandoff, prebootDraftBaseLookup, PrebootHandoff } from "./open";
import { ReconcileOptions, ReconcileResult } from "./reconcile";
import { openWithManifest } from "./restored";
import { deleteContentFile, FileContext, hasContentOfItsOwn, saveContentFile } from "./save";
import { ENABLED_CONFIG, FilesState, hasOtherSyncAdaptor, isPluginEnabled, keepSelected, saveToFolder, writeState } from "./switch";
import { getStore, getSyncer, readHeadManifest, setStore, storeIntoWiki, TiddlerFilesStore, WikiStorage } from "./store";

const folderApi = (() => {
    try { return hasSaver ? require("$:/plugins/slaymaker1907/browser-nativesaver/folder.js") : null; } catch { return null; }
})();
const { changedSinceSave = () => false, lastChange = () => 0, isPeerChange, markSnapshotDirty, registerTiddlerFiles, saveSnapshot, wikiStorage, withWikiSaveLock, storageOnWebDav = async () => false } = folderApi || {
    changedSinceSave: () => false, lastChange: () => 0, isPeerChange: () => false, markSnapshotDirty: () => {}, registerTiddlerFiles: () => () => {},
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
    private readonly writableCache = new WeakMap<object, boolean>();
    private readonly fallback: FallbackCoordinator;
    private preboot: PrebootHandoff | null = null;
    private bootManifest: TiddlerFilesManifest | null = null;
    private storage: WikiStorage | null = null;
    private storageReady = false;
    private modeApplicable = true;
    // Whether code was edited since the wiki file was last saved.
    private pendingSnapshot = false;
    private reconciledConflicts = false;
    private reconciledStorage: WikiStorage | null = null;
    // The folder the store's files are in, also once it is out of reach.
    private lastStorage: WikiStorage | null = null;
    private refreshPromise: Promise<void> | null = null;
    private refreshQueued = false;
    private folderChoice: FolderChoice = "ask";
    private askedStorage: WikiStorage | null = null;
    private nodeFolder: { storage: WikiStorage; file: string } | null = null;
    private reopenFromWiki = false;
    private unregisterFolder: (() => void) | null = null;
    private changeListener: ((changes: Record<string, any>) => void) | null = null;
    private destroyed = false;

    constructor(options: { wiki: any }) {
        this.wiki = options.wiki;
        this.store = getStore(this.wiki) || new TiddlerFilesStore(this.wiki);
        setStore(this.wiki, this.store);
        this.store.setActiveCheck(() => this.isActive());
        this.store.filesReached = () => this.storage !== null;
        this.fallback = new FallbackCoordinator(this.wiki, () => this.isActive(), () => this.destroyed, changedSinceSave, lastChange);

        this.preboot = consumePrebootHandoff();
        this.bootManifest = this.preboot ? this.preboot.manifest : readHeadManifest();
        keepSelected(this.wiki);
        if (!this.bootManifest) {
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
            hasContentOfItsOwn: (info: { html: string, base: Map<string, any>, theirs: Map<string, any> }) => this.storage ? hasContentOfItsOwn(this.fileContext(), this.storage, info) : Promise.resolve("yet"),
            onFolderReady: () => this.onStorageGranted(),
            writtenBefore: (title: string, tiddler: any, time: number) => this.writtenBefore(title, tiddler, time)
        });
        this.changeListener = changes => this.onWikiChange(changes);
        this.wiki.addEventListener("change", this.changeListener);
        if (typeof $tw !== "undefined" && typeof $tw.addUnloadTask === "function") {
            $tw.addUnloadTask((event: any) => this.fallback.unloadWarning(event, this.pendingSnapshot && this.fallback.codeUnsaved()));
        }
        if (typeof $tw !== "undefined" && $tw.rootWidget && typeof $tw.rootWidget.addEventListener === "function") {
            $tw.rootWidget.addEventListener("nst-load-files", () => this.chooseFolderFiles("load"));
            $tw.rootWidget.addEventListener("nst-keep-wiki", () => this.chooseFolderFiles("keep"));
        }
        if (backupMark(window) && !isWikiEncrypted(this.wiki)) {
            writeState(this.wiki, "wait");
        }
        void this.refreshStorage();
    }

    chooseFolderFiles(choice: FolderChoice) {
        if (this.destroyed) {
            return;
        }
        this.folderChoice = choice;
        this.askedStorage = null;
        // What was edited while it asked is the wiki's.
        this.reopenFromWiki = Boolean(this.bootManifest);
        stopAsking(this.wiki);
        void this.refreshStorage(true);
    }

    private fileContext(): FileContext {
        return { wiki: this.wiki, store: this.store, initialTiddlers: this.initialTiddlers };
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
                    if (this.store.get("tiddlers", title)) {
                        this.store.peers.delivered(title, null);
                    }
                } else {
                    const count = typeof this.wiki.getChangeCount === "function" ? this.wiki.getChangeCount(title) : 0;
                    this.peerChanges.set(title, count);
                    // The page has the other tab's version now, not the one a draft was opened from.
                    this.draftRevisions.consumeForSave(title);
                    this.peerDeletes.delete(title);
                    if (this.knownGroups.get(title) === "content") {
                        this.store.peers.delivered(title, this.wiki.getTiddler(title));
                    }
                }
            } else {
                this.peerChanges.delete(title);
                this.peerDeletes.delete(title);
            }
        }
        if (changes[SAVER_STATUS] && this.fallback.onStatusChange()) {
            this.pendingSnapshot = this.pendingSnapshot && this.fallback.codeUnsaved();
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

    // For tab sync, which then does not send the tiddler to a tab opened at `time`: whether its
    // file had this page's version by then, or was deleted by then when `tiddler` is the saved
    // version of one deleted here.
    private writtenBefore(title: string, tiddler: any, time: number): boolean {
        if (!this.isActive() || !this.storageReady) {
            return false;
        }
        if (this.wiki.getTiddler(title) === tiddler) {
            return this.store.fileHadBefore(tiddler, time);
        }
        return !this.wiki.tiddlerExists(title) && this.store.fileDeletedBefore(title, time)
            && tiddlerGroup(tiddler, name => this.wiki.getTiddler(name)) === "content";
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
        // Not on a WebDAV server, nor where the server does not say: nothing was tried there, and
        // the opening script reads only the list the loader gives.
        const ok = await storage.canWrite(PROBE_PATH).catch(() => false) && !(await storageOnWebDav(storage).catch(() => true));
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

    // `state` is what the settings say from now on. Without one, they keep what they said.
    private leaveStorage(applicable: boolean, state: FilesState | null, file?: string) {
        this.storage = null;
        this.storageReady = false;
        this.reconciledStorage = null;
        this.modeApplicable = applicable;
        if (state) {
            writeState(this.wiki, state, file);
        }
        if (!applicable) {
            this.flushSyncer();
            // The syncer, with no task left, shows the wiki as saved.
            this.fallback.preserveDirtyDom();
        }
    }

    private async probeStorage() {
        if (!isPluginEnabled(this.wiki) || isWikiEncrypted(this.wiki)) {
            this.askedStorage = null;
            this.nodeFolder = null;
            stopAsking(this.wiki);
            this.leaveStorage(false, isPluginEnabled(this.wiki) ? "password" : null);
            return;
        }
        const nextStorage: WikiStorage | null = await wikiStorage().catch(() => null);
        if (!nextStorage) {
            this.leaveStorage(canAwaitFolderStorage(this.wiki), "wait");
            return;
        }
        const canWrite = await this.checkCanWrite(nextStorage);
        // A folder left to TiddlyWiki on Node.js is not listed again until the setting is cleared.
        const forNode = this.nodeFolder && this.nodeFolder.storage === nextStorage ? this.nodeFolder.file : null;
        if (!canWrite || forNode || this.askedStorage === nextStorage) {
            this.leaveStorage(false, !canWrite ? "refused" : forNode ? "node" : "ask", forNode || undefined);
            return;
        }
        this.modeApplicable = true;
        let exported = false;
        if (this.reconciledStorage !== nextStorage) {
            if (this.lastStorage === nextStorage) {
                // Back in the folder it left: the edits made meanwhile are checked against its files.
                this.bootManifest = this.store.manifest();
                this.reopenFromWiki = true;
            } else if (this.lastStorage) {
                // Another folder has none of these files: each tiddler is written there.
                this.store.forgetManifest();
            }
            this.lastStorage = null;
            let reconciled: ReconcileResult | null;
            const change = changedSinceSave() ? lastChange() - 1 : lastChange();
            try {
                reconciled = await withWikiSaveLock(() => this.openFolder(nextStorage));
            } catch (err) {
                if (err instanceof NodeFolderError) {
                    // No longer this wiki's folder alone: as a wiki that never had tiddler files.
                    this.store.forgetManifest();
                    this.bootManifest = null;
                    this.preboot = null;
                    this.nodeFolder = { storage: nextStorage, file: err.file };
                    this.leaveStorage(false, "node", err.file);
                    return;
                }
                this.writableCache.set(nextStorage, false);
                this.leaveStorage(false, "refused");
                return;
            }
            if (!reconciled) {
                this.askedStorage = this.folderChoice === "ask" ? nextStorage : null;
                this.leaveStorage(false, this.folderChoice === "ask" ? "ask" : "keep");
                return;
            }
            exported = !this.bootManifest || Boolean(reconciled.restored);
            this.preboot = this.bootManifest = null;
            this.folderChoice = this.folderChoice === "load" || reconciled.restored ? "ask" : this.folderChoice;
            this.draftRevisions.refreshBaseHashes(title => this.store.getHash("tiddlers", title));
            if (reconciled.changedTitles.length > 0 || reconciled.needsSnapshot) {
                this.reconciledConflicts = true;
                markSnapshotDirty();
            }
            this.reconciledStorage = this.lastStorage = nextStorage;
            this.fallback.changeBeforeExport = exported ? change : this.fallback.changeBeforeExport;
        }
        this.storage = nextStorage;
        this.storageReady = true;
        writeState(this.wiki, "yes");
        this.fallback.clearDirty();
        this.flushSyncer();
        if (exported || this.pendingSnapshot) {
            this.triggerCodeSnapshot(false);
        }
    }

    private async openFolder(storage: WikiStorage): Promise<ReconcileResult | null> {
        if (this.reopenFromWiki) {
            this.reopenFromWiki = false;
            this.initialTiddlers.clear();
            this.initialDrafts.clear();
            this.seedKnownGroups();
        }
        const options: ReconcileOptions = {
            wiki: this.wiki, store: this.store, storage, manifest: this.bootManifest,
            snapshotTiddlers: new Map(this.initialTiddlers), snapshotDrafts: new Map(this.initialDrafts),
            preboot: this.preboot, storeInWiki: fields => (this.draftRevisions.consumeForSave(fields.title), storeIntoWiki(this.wiki, fields)),
            deleteFromWiki: title => (this.draftRevisions.forget(title), this.wiki.deleteTiddler(title)),
            hasOpenDraft: (title, except) => this.draftRevisions.hasActiveDraftFor(title, except)
        };
        const opened = options.manifest ? await openWithManifest(options, this.folderChoice) : null;
        if (options.manifest && !(opened && opened.withoutFiles)) {
            return opened;
        }
        if (opened) {
            // The wiki file came to this folder without its tiddler files: as a wiki that never had any.
            this.store.forgetManifest();
            this.bootManifest = null;
            this.preboot = null;
        }
        return openWithoutManifest({ ...options, manifest: null, preboot: null }, this.folderChoice);
    }

    private flushSyncer() {
        const syncer = getSyncer(this.wiki);
        if (syncer && typeof syncer.processTaskQueue === "function") {
            syncer.processTaskQueue();
        }
    }

    private triggerCodeSnapshot(edited = true) {
        this.pendingSnapshot = true;
        this.fallback.triggerCodeSnapshot(edited, saveSnapshot, saved => {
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
        let finishAfterCallback: (() => void) | null = null;
        let resultInfo: Record<string, any> = {};
        let resultRev = "";
        const context = this.fileContext();

        withWikiSaveLock(async () => {
            await this.store.peers.settled();
            if (group === "draft") {
                const saved = await this.store.saveDraft(storage, tiddler);
                resultInfo = { file: saved.file };
                resultRev = saved.revision;
                return;
            }

            const outcome = await saveContentFile(context, storage, tiddler, draftBase);
            resultInfo = outcome.info;
            resultRev = outcome.revision;
            finishAfterCallback = outcome.finish;
            if (!outcome.finish && outcome.revision) {
                this.store.noteRevision(tiddler, outcome.revision);
            }
        }).then(() => {
            callback(null, resultInfo, resultRev);
            this.finishTask(context, finishAfterCallback);
        }, (err: any) => {
            this.draftRevisions.keepForRetry(this.wiki, tiddler.fields.title, "save", draftBase);
            callback(err);
        });
    }

    private finishTask(context: FileContext, finish: (() => void) | null) {
        if (finish) {
            finish();
        }
        // The file stays as it is, and the wiki file still has the tiddler: saved, it has it no more.
        if (context.leftUnreadable) {
            this.triggerCodeSnapshot();
        }
    }

    private deletedGroup(title: string): TiddlerGroup {
        const known = this.knownGroups.get(title);
        if (known) {
            this.knownGroups.delete(title);
            return known;
        }
        return this.store.get("drafts", title) ? "draft" : this.store.get("tiddlers", title) ? "content" : tiddlerGroup({ title });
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
        let restoreAfterCallback: (() => void) | null = null;
        const context = this.fileContext();
        withWikiSaveLock(async () => {
            await this.store.peers.settled();
            if (group === "draft") {
                await this.store.deleteDraft(storage, title);
                return;
            }

            restoreAfterCallback = await deleteContentFile(context, storage, title, draftDelete);
        }).then(() => {
            callback(null);
            this.finishTask(context, restoreAfterCallback);
        }, (err: any) => {
            this.draftRevisions.keepForRetry(this.wiki, title, "delete", draftDelete);
            callback(err);
        });
    }
}

// For a browser, with a Native Saver that knows tiddler files, and the setting selected as the wiki opens.
const canRun = typeof $tw !== "undefined" && $tw.browser && folderApi && typeof folderApi.registerTiddlerFiles === "function";
// A wiki that syncs with a server keeps its own sync adaptor, and the settings say so.
const synced = canRun && hasOtherSyncAdaptor();
if (synced) {
    writeState($tw.wiki, "server");
}
export const adaptorClass = canRun && !synced && isPluginEnabled($tw.wiki) ? TiddlerFilesAdaptor : undefined;
