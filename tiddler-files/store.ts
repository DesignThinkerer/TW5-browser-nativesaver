/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/store.js
type: application/javascript
module-type: library

In-memory file/hash/ETag index for tiddlers/ and drafts/, BroadcastChannel peer updates,
<head> manifest snapshot assembly, and desktop sync-tool conflict reconciliation.

\*/

import {
    canReadFromFolder,
    deserializeTiddlerFile,
    extractManifest,
    fileNameKey,
    hash128,
    isWikiEncrypted,
    ManifestTuple,
    serializeTiddler,
    TiddlerExtension,
    tiddlerFileName,
    TiddlerFilesManifest
} from "./format";
import {
    isSyncToolConflictFile,
    makeConflictCopy,
    sameContent,
    showConflictAlert
} from "./conflicts";

export interface StorageEntry {
    kind: "file" | "directory";
    name: string;
    size: number;
    lastModified: number;
    etag?: string;
}

export interface StorageFile extends File {
    readonly etag?: string;
}

export interface ExpectedVersion {
    etag?: string | null;
    size?: number;
    lastModified?: number;
    sha256?: string;
}

export interface WikiStorage {
    list(path: string): Promise<StorageEntry[]>;
    read(path: string): Promise<StorageFile>;
    entry(path: string): Promise<StorageEntry>;
    write(path: string, content: Blob | string): Promise<void>;
    put(path: string, content: Blob | string, expected?: ExpectedVersion | null): Promise<StorageEntry>;
    canWrite(path: string): Promise<boolean>;
    delete(path: string, expected?: ExpectedVersion | null): Promise<void>;
}

export interface TrackedFile {
    file: string;
    title: string;
    size: number;
    mtime: number;
    hash: string | null;
    etag?: string;
}

export type FolderSection = "tiddlers" | "drafts";

const stores = new WeakMap<object, TiddlerFilesStore>();

export function setStore(wiki: object, store: TiddlerFilesStore): void {
    stores.set(wiki, store);
}

export function getStore(wiki: object): TiddlerFilesStore | null {
    return stores.get(wiki) || null;
}

export function getSyncer(wiki: any): any | null {
    return typeof $tw !== "undefined" && $tw.syncer && $tw.syncer.wiki === wiki ? $tw.syncer : null;
}

export function storeIntoWiki(wiki: any, fields: Record<string, any>) {
    const syncer = getSyncer(wiki);
    if (syncer && syncer.syncadaptor && typeof syncer.storeTiddler === "function") {
        syncer.storeTiddler(fields);
    } else {
        wiki.addTiddler(new $tw.Tiddler(fields));
    }
}

export function clearSyncerEntry(wiki: any, title: string) {
    const syncer = getSyncer(wiki);
    if (syncer && syncer.tiddlerInfo) {
        delete syncer.tiddlerInfo[title];
        if (typeof syncer.updateDirtyStatus === "function") {
            syncer.updateDirtyStatus();
        }
    }
}

export function readHeadManifest(): TiddlerFilesManifest | null {
    if (typeof window === "undefined" || !window.document || typeof window.document.querySelector !== "function") {
        return null;
    }
    const el = window.document.querySelector("#nativesaver-tiddlers-manifest");
    const json = el && typeof el.textContent === "string" ? el.textContent : "";
    if (!json) {
        return null;
    }
    return extractManifest(`<script id="nativesaver-tiddlers-manifest" type="application/json">${json}</script>`);
}

export async function readOrNull(storage: WikiStorage, path: string): Promise<StorageFile | null> {
    try {
        return await storage.read(path);
    } catch (err: any) {
        if (err && err.name === "NotFoundError") {
            return null;
        }
        throw err;
    }
}

export function expectedFromFile(file: StorageFile, sha256?: string): ExpectedVersion {
    return {
        ...(file.etag ? { etag: file.etag } : {}),
        size: file.size,
        lastModified: file.lastModified,
        ...(sha256 !== undefined ? { sha256 } : {})
    };
}

export function expectedFromEntry(entry: StorageEntry): ExpectedVersion {
    return {
        ...(entry.etag ? { etag: entry.etag } : {}),
        size: entry.size,
        ...(entry.lastModified > 0 ? { lastModified: entry.lastModified } : {})
    };
}

interface StoreMessage {
    tabId: string;
    type: "written" | "deleted";
    folder: FolderSection;
    title: string;
    entry?: TrackedFile;
}

// Holds tracked file metadata, coordinates file allocation and BroadcastChannel peer updates, and
// reconciles desktop sync-tool conflicted copies inside tiddlers/.
export class TiddlerFilesStore {
    private readonly tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    private readonly tiddlers = new Map<string, TrackedFile>();
    private readonly drafts = new Map<string, TrackedFile>();
    private readonly knownDiskFiles: Record<FolderSection, Set<string>> = {
        tiddlers: new Set(),
        drafts: new Set()
    };
    private channel: BroadcastChannel | null = null;
    private activeCheck: () => boolean = () => false;

    constructor(private wiki: any) {
        this.connectChannel();
    }

    setActiveCheck(fn: () => boolean) {
        this.activeCheck = fn;
    }

    isManifestActive(): boolean {
        return this.activeCheck() && !isWikiEncrypted(this.wiki);
    }

    private connectChannel() {
        if (typeof window === "undefined" || typeof window.BroadcastChannel !== "function" || !window.location) {
            return;
        }
        const { protocol, origin, pathname } = window.location;
        if (protocol !== "http:" && protocol !== "https:") {
            return;
        }
        try {
            const name = `tw-nativesaver-tiddlers:${origin}${pathname}`;
            this.channel = new window.BroadcastChannel(name);
            this.channel.onmessage = (event: MessageEvent) => this.onChannelMessage(event.data);
        } catch {
            this.channel = null;
        }
    }

    private onChannelMessage(msg: any) {
        if (!msg || msg.tabId === this.tabId || (msg.folder !== "tiddlers" && msg.folder !== "drafts")) {
            return;
        }
        const map = this.mapOf(msg.folder);
        if (msg.type === "written" && msg.entry && typeof msg.entry.title === "string") {
            map.set(msg.entry.title, { ...msg.entry });
            const syncer = getSyncer(this.wiki);
            if (syncer && syncer.tiddlerInfo && syncer.tiddlerInfo[msg.entry.title] && msg.entry.hash) {
                syncer.tiddlerInfo[msg.entry.title].revision = msg.entry.hash;
            }
        } else if (msg.type === "deleted" && typeof msg.title === "string") {
            map.delete(msg.title);
        }
    }

    private postMessage(msg: StoreMessage) {
        if (this.channel) {
            try {
                this.channel.postMessage(msg);
            } catch {
            }
        }
    }

    destroy() {
        if (this.channel) {
            try {
                this.channel.close();
            } catch {
            }
            this.channel = null;
        }
    }

    private mapOf(folder: FolderSection): Map<string, TrackedFile> {
        return folder === "drafts" ? this.drafts : this.tiddlers;
    }

    get(folder: FolderSection, title: string): TrackedFile | null {
        return this.mapOf(folder).get(title) || null;
    }

    getHash(folder: FolderSection, title: string): string | null {
        const entry = this.mapOf(folder).get(title);
        return entry ? entry.hash : null;
    }

    allTitles(folder: FolderSection): string[] {
        return [...this.mapOf(folder).keys()];
    }

    seedFromManifest(manifest: TiddlerFilesManifest) {
        for (const [folder, section] of [["tiddlers", manifest.tiddlers], ["drafts", manifest.drafts]] as const) {
            const map = this.mapOf(folder);
            for (const [file, [title, size, mtime, hash]] of Object.entries(section)) {
                map.set(title, { file, title, size, mtime, hash });
            }
        }
    }

    manifest(): TiddlerFilesManifest {
        const serializeSection = (map: Map<string, TrackedFile>): Record<string, ManifestTuple> => {
            const out: Record<string, ManifestTuple> = {};
            const sorted = [...map.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
            for (const item of sorted) {
                out[item.file] = [item.title, item.size, item.mtime, item.hash];
            }
            return out;
        };
        return {
            version: 1,
            tiddlers: serializeSection(this.tiddlers),
            drafts: serializeSection(this.drafts)
        };
    }

    allocateFile(folder: FolderSection, title: string, extension: TiddlerExtension): { file: string, previousFile: string | null } {
        const map = this.mapOf(folder);
        const existing = map.get(title) || null;
        const taken: string[] = [];
        for (const [otherTitle, entry] of map) {
            if (otherTitle !== title) {
                taken.push(entry.file);
            }
        }
        for (const unknown of this.knownDiskFiles[folder]) {
            if (!existing || fileNameKey(unknown) !== fileNameKey(existing.file)) {
                taken.push(unknown);
            }
        }
        const file = tiddlerFileName(title, extension, {
            currentFile: existing ? existing.file : null,
            taken
        });
        return { file, previousFile: existing ? existing.file : null };
    }

    recordWritten(folder: FolderSection, entry: TrackedFile, broadcast = true) {
        this.mapOf(folder).set(entry.title, { ...entry });
        this.knownDiskFiles[folder].delete(entry.file);
        if (broadcast) {
            this.postMessage({ tabId: this.tabId, type: "written", folder, title: entry.title, entry });
        }
    }

    recordDeleted(folder: FolderSection, title: string, broadcast = true) {
        const existing = this.mapOf(folder).get(title);
        if (existing) {
            this.knownDiskFiles[folder].delete(existing.file);
            this.mapOf(folder).delete(title);
        }
        if (broadcast) {
            this.postMessage({ tabId: this.tabId, type: "deleted", folder, title });
        }
    }

    // Detects and normalizes sync-tool conflicted copies (Dropbox/Syncthing/Seafile) and any second
    // file in tiddlers/ deserializing to an already-claimed title, always writing the safe conflict
    // tiddler before deleting the raw duplicate file.
    async reconcileSyncToolConflicts(
        storage: WikiStorage,
        storeInWiki: (fields: Record<string, any>) => void
    ): Promise<string[]> {
        let entries: StorageEntry[];
        try {
            entries = await storage.list("tiddlers");
        } catch (err: any) {
            if (err && err.name === "NotFoundError") {
                return [];
            }
            throw err;
        }
        const diskFiles = entries.filter(e => e.kind === "file" && /\.(tid|json)$/i.test(e.name));
        this.knownDiskFiles.tiddlers.clear();
        for (const entry of diskFiles) {
            this.knownDiskFiles.tiddlers.add(entry.name);
        }

        const trackedByKey = new Map<string, TrackedFile>();
        for (const item of this.tiddlers.values()) {
            trackedByKey.set(fileNameKey(item.file), item);
        }

        interface ParsedDisk {
            entry: StorageEntry;
            tiddler: any;
            hash: string;
            etag?: string;
            syncConflict: boolean;
        }
        const toInspect = diskFiles.filter(entry => {
            if (isSyncToolConflictFile(entry.name)) {
                return true;
            }
            const known = trackedByKey.get(fileNameKey(entry.name));
            return !known || known.size !== entry.size || known.mtime !== entry.lastModified;
        });

        const parsedList: ParsedDisk[] = [];
        for (const entry of toInspect) {
            let file: StorageFile;
            try {
                file = await storage.read(`tiddlers/${entry.name}`);
            } catch (err: any) {
                if (err && err.name === "NotFoundError") {
                    continue;
                }
                throw err;
            }
            const text = await file.text();
            const tiddler = deserializeTiddlerFile(entry.name, text);
            if (!tiddler || !canReadFromFolder(tiddler, "tiddlers")) {
                continue;
            }
            const hash = await hash128(new Uint8Array(await file.arrayBuffer()));
            parsedList.push({
                entry,
                tiddler,
                hash,
                etag: file.etag || entry.etag,
                syncConflict: isSyncToolConflictFile(entry.name)
            });
        }

        const byTitle = new Map<string, ParsedDisk[]>();
        for (const item of parsedList) {
            const title: string = item.tiddler.fields.title;
            const list = byTitle.get(title) || [];
            list.push(item);
            byTitle.set(title, list);
        }

        // Include unchanged tracked titles so an extra file matching a tracked title collides against it.
        const diskByKey = new Map(diskFiles.map(e => [fileNameKey(e.name), e]));
        const createdTitles = new Set<string>();
        const alerts: string[] = [];

        for (const [title, group] of byTitle) {
            const tracked = this.tiddlers.get(title);
            const trackedDisk = tracked && diskByKey.get(fileNameKey(tracked.file));
            const canonicalFromGroup = group.find(item => !item.syncConflict && tracked && fileNameKey(item.entry.name) === fileNameKey(tracked.file))
                || group.find(item => !item.syncConflict && fileNameKey(item.entry.name) === fileNameKey(tiddlerFileName(title, ".tid")))
                || group.find(item => !item.syncConflict && fileNameKey(item.entry.name) === fileNameKey(tiddlerFileName(title, ".json")))
                || group.find(item => !item.syncConflict)
                || null;

            let canonicalTiddler = canonicalFromGroup ? canonicalFromGroup.tiddler : null;
            if (!canonicalTiddler && trackedDisk && tracked) {
                try {
                    const cf = await storage.read(`tiddlers/${tracked.file}`);
                    const ct = deserializeTiddlerFile(tracked.file, await cf.text());
                    if (ct && canReadFromFolder(ct, "tiddlers")) {
                        canonicalTiddler = ct;
                    }
                } catch {
                }
            }
            if (!canonicalTiddler && this.wiki.tiddlerExists(title)) {
                canonicalTiddler = this.wiki.getTiddler(title);
            }

            if (canonicalFromGroup) {
                this.recordWritten("tiddlers", {
                    file: canonicalFromGroup.entry.name,
                    title,
                    size: canonicalFromGroup.entry.size,
                    mtime: canonicalFromGroup.entry.lastModified,
                    hash: canonicalFromGroup.hash,
                    etag: canonicalFromGroup.etag
                }, false);
            }

            const extras = canonicalFromGroup ? group.filter(item => item !== canonicalFromGroup) : group;
            for (const extra of extras) {
                if (canonicalTiddler && sameContent(canonicalTiddler, extra.tiddler)) {
                    await storage.delete(`tiddlers/${extra.entry.name}`, expectedFromEntry(extra.entry)).catch(() => {});
                    this.knownDiskFiles.tiddlers.delete(extra.entry.name);
                    continue;
                }
                const copy = makeConflictCopy(extra.tiddler, candidate => this.wiki.tiddlerExists(candidate) || createdTitles.has(candidate));
                const copyTitle: string = copy.fields.title;
                createdTitles.add(copyTitle);
                const { extension, text } = serializeTiddler(copy);
                const { file: copyFile } = this.allocateFile("tiddlers", copyTitle, extension);
                const written = await storage.put(`tiddlers/${copyFile}`, text, null);
                const copyHash = await hash128(text);
                this.recordWritten("tiddlers", {
                    file: copyFile,
                    title: copyTitle,
                    size: written.size,
                    mtime: written.lastModified,
                    hash: copyHash,
                    etag: written.etag
                });
                storeInWiki(copy.getFieldStrings());
                await storage.delete(`tiddlers/${extra.entry.name}`, expectedFromEntry(extra.entry)).catch(() => {});
                this.knownDiskFiles.tiddlers.delete(extra.entry.name);
                alerts.push(`Sync conflict on "${title}" (${extra.entry.name}); kept copy as "${copyTitle}".`);
            }
        }

        if (alerts.length > 0) {
            showConflictAlert(this.wiki, alerts.join(" "));
        }
        return [...createdTitles];
    }

    async writeConflictCopy(storage: WikiStorage, tiddler: any, message: string): Promise<any> {
        const copy = makeConflictCopy(tiddler, candidate => this.wiki.tiddlerExists(candidate));
        const copyTitle: string = copy.fields.title;
        const { extension, text } = serializeTiddler(copy);
        const { file: copyFile } = this.allocateFile("tiddlers", copyTitle, extension);
        const entry = await storage.put(`tiddlers/${copyFile}`, text, null);
        const hash = await hash128(text);
        this.recordWritten("tiddlers", {
            file: copyFile,
            title: copyTitle,
            size: entry.size,
            mtime: entry.lastModified,
            hash,
            etag: entry.etag
        });
        showConflictAlert(this.wiki, message);
        return copy;
    }
}
