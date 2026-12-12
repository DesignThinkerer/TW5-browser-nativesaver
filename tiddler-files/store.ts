/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/store.js
type: application/javascript
module-type: library

In-memory file/hash/ETag index for tiddlers/ and drafts/, BroadcastChannel peer updates,
<head> manifest snapshot assembly, and desktop sync-tool conflict reconciliation.

\*/

import { canReadFromFolder, deserializeTiddlerFile, fileNameKey, hash128, isWikiEncrypted, ManifestTuple, parseManifest, serializeTiddler, TiddlerExtension, tiddlerFileName, TiddlerFilesManifest, tiddlerGroup } from "./format";
import { isSyncToolConflictFile, makeConflictCopy, sameContent, showConflictAlert } from "./conflicts";

export interface StorageEntry { kind: "file" | "directory"; name: string; size: number; lastModified: number; etag?: string; }
export interface StorageFile extends File { readonly etag?: string; }
export interface ExpectedVersion { etag?: string | null; size?: number; lastModified?: number; sha256?: string; }
export interface TrackedFile { file: string; title: string; size: number; mtime: number; hash: string | null; etag?: string; }
export type FolderSection = "tiddlers" | "drafts";

export interface WikiStorage {
    list(path: string): Promise<StorageEntry[]>;
    read(path: string): Promise<StorageFile>;
    entry(path: string): Promise<StorageEntry>;
    write(path: string, content: Blob | string): Promise<void>;
    put(path: string, content: Blob | string, expected?: ExpectedVersion | null): Promise<StorageEntry>;
    canWrite(path: string): Promise<boolean>;
    delete(path: string, expected?: ExpectedVersion | null): Promise<void>;
}

const utf8Decoder = typeof TextDecoder === "function" ? new TextDecoder() : null;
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

export function hasUnsyncedLocalChange(wiki: any, title: string): boolean {
    const syncer = getSyncer(wiki);
    const exists = Boolean(wiki.tiddlerExists(title));
    const changeCount = typeof wiki.getChangeCount === "function" ? wiki.getChangeCount(title) : 0;
    if (syncer && syncer.tiddlerInfo) {
        const info = syncer.tiddlerInfo[title];
        return exists ? (!info || changeCount > info.changeCount) : (Boolean(info) || changeCount > 0);
    }
    return changeCount > 0;
}

export function readHeadManifest(): TiddlerFilesManifest | null {
    if (typeof window === "undefined" || !window.document) {
        return null;
    }
    const doc: any = window.document;
    const el = typeof doc.getElementById === "function"
        ? doc.getElementById("nativesaver-tiddlers-manifest")
        : (typeof doc.querySelector === "function" ? doc.querySelector("#nativesaver-tiddlers-manifest") : null);
    const json = el && typeof el.textContent === "string" ? el.textContent : "";
    return json ? parseManifest(json) : null;
}

export async function readBytesAndText(file: StorageFile): Promise<{ bytes: Uint8Array, text: string }> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = utf8Decoder ? utf8Decoder.decode(bytes) : await file.text();
    return { bytes, text };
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
    private readonly knownDiskFiles: Record<FolderSection, Set<string>> = { tiddlers: new Set(), drafts: new Set() };
    private channel: BroadcastChannel | null = null;
    private activeCheck: () => boolean = () => false;
    private seededManifestPresent = false;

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
        const { protocol, href, origin, pathname, search } = window.location;
        if (protocol !== "http:" && protocol !== "https:") {
            return;
        }
        try {
            const address = typeof href === "string" && href.length > 0
                ? href.split("#")[0]
                : `${origin}${pathname}${search || ""}`;
            const name = `tw-nativesaver-tiddlers:${address}`;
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
        this.seededManifestPresent = true;
        for (const [folder, section] of [["tiddlers", manifest.tiddlers], ["drafts", manifest.drafts]] as const) {
            const map = this.mapOf(folder);
            for (const [file, [title, size, mtime, hash]] of Object.entries(section)) {
                map.set(title, { file, title, size, mtime, hash });
            }
        }
    }

    // For a wiki file that came to a folder without its tiddler files.
    forgetManifest() {
        this.seededManifestPresent = false;
        for (const folder of ["tiddlers", "drafts"] as const) {
            this.mapOf(folder).clear();
            this.knownDiskFiles[folder].clear();
        }
    }

    hasPreservedManifest(): boolean {
        return this.seededManifestPresent || this.tiddlers.size > 0 || this.drafts.size > 0;
    }

    isWikiSynced(): boolean {
        const lookup = (name: string) => this.wiki.getTiddler(name);
        let contentCount = 0;
        let draftCount = 0;
        let synced = true;
        this.wiki.each((tiddler: any, title: string) => {
            if (!synced) {
                return;
            }
            const group = tiddlerGroup(tiddler, lookup);
            if (group === "content") {
                contentCount++;
                const tracked = this.tiddlers.get(title);
                if (!tracked || tracked.hash === null || hasUnsyncedLocalChange(this.wiki, title)) {
                    synced = false;
                }
            } else if (group === "draft") {
                draftCount++;
                const tracked = this.drafts.get(title);
                if (!tracked || tracked.hash === null || hasUnsyncedLocalChange(this.wiki, title)) {
                    synced = false;
                }
            }
        });
        return synced && contentCount === this.tiddlers.size && draftCount === this.drafts.size;
    }

    resetTracked(folder: FolderSection, entries: TrackedFile[], diskNames: Iterable<string>) {
        this.seededManifestPresent = true;
        const map = this.mapOf(folder);
        map.clear();
        for (const entry of entries) {
            map.set(entry.title, { ...entry });
        }
        this.setKnownDiskFiles(folder, diskNames);
    }

    setKnownDiskFiles(folder: FolderSection, diskNames: Iterable<string>) {
        const trackedKeys = new Set<string>();
        for (const item of this.mapOf(folder).values()) {
            trackedKeys.add(fileNameKey(item.file));
        }
        const set = this.knownDiskFiles[folder];
        set.clear();
        for (const name of diskNames) {
            if (!trackedKeys.has(fileNameKey(name))) {
                set.add(name);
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
        return { version: 1, tiddlers: serializeSection(this.tiddlers), drafts: serializeSection(this.drafts) };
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
        const file = tiddlerFileName(title, extension, { currentFile: existing ? existing.file : null, taken });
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

    rememberDiskFile(folder: FolderSection, file: string) {
        this.knownDiskFiles[folder].add(file);
    }

    // Detects and normalizes sync-tool conflicted copies (Dropbox/Syncthing/Seafile) and any second
    // file in tiddlers/ deserializing to an already-claimed title, always writing the safe conflict
    // tiddler before deleting the raw duplicate file.
    async reconcileSyncToolConflicts(
        storage: WikiStorage,
        storeInWiki: (fields: Record<string, any>) => void,
        hasOpenDraft: (title: string) => boolean = () => false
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

        interface ParsedDisk { entry: StorageEntry; tiddler: any; hash: string; etag?: string; syncConflict: boolean; }
        const toInspect = diskFiles.filter(entry => {
            if (isSyncToolConflictFile(entry.name)) {
                return true;
            }
            const known = trackedByKey.get(fileNameKey(entry.name));
            return !known || known.size !== entry.size || known.mtime !== entry.lastModified;
        });

        const parsedList: ParsedDisk[] = [];
        for (const entry of toInspect) {
            const file = await readOrNull(storage, `tiddlers/${entry.name}`);
            if (!file) {
                continue;
            }
            const { bytes, text } = await readBytesAndText(file);
            const tiddler = deserializeTiddlerFile(entry.name, text);
            if (!tiddler || !canReadFromFolder(tiddler, "tiddlers")) {
                continue;
            }
            parsedList.push({
                entry, tiddler, hash: await hash128(bytes),
                etag: file.etag || entry.etag, syncConflict: isSyncToolConflictFile(entry.name)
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
        const changedTitles = new Set<string>();
        const alerts: string[] = [];

        for (const [title, group] of byTitle) {
            const tracked = this.tiddlers.get(title);
            const trackedDisk = tracked && diskByKey.get(fileNameKey(tracked.file));
            // An unchanged tracked file is not read again, but it still holds the title.
            const trackedUnread = Boolean(tracked && trackedDisk && !group.some(item => fileNameKey(item.entry.name) === fileNameKey(tracked.file)));
            const canonicalFromGroup = trackedUnread ? null
                : group.find(item => !item.syncConflict && tracked && fileNameKey(item.entry.name) === fileNameKey(tracked.file))
                || group.find(item => !item.syncConflict && fileNameKey(item.entry.name) === fileNameKey(tiddlerFileName(title, ".tid")))
                || group.find(item => !item.syncConflict && fileNameKey(item.entry.name) === fileNameKey(tiddlerFileName(title, ".json")))
                || group.find(item => !item.syncConflict)
                || null;

            let canonicalTiddler = canonicalFromGroup ? canonicalFromGroup.tiddler : null;
            if (!canonicalTiddler && trackedDisk && tracked) {
                try {
                    const cf = await storage.read(`tiddlers/${tracked.file}`);
                    const { text: ctText } = await readBytesAndText(cf);
                    const ct = deserializeTiddlerFile(tracked.file, ctText);
                    if (ct && canReadFromFolder(ct, "tiddlers") && ct.fields.title === title) {
                        canonicalTiddler = ct;
                    }
                } catch {
                }
            }
            if (!canonicalTiddler && this.wiki.tiddlerExists(title)) {
                canonicalTiddler = this.wiki.getTiddler(title);
            }

            if (canonicalFromGroup) {
                const wikiTiddler = this.wiki.tiddlerExists(title) ? this.wiki.getTiddler(title) : null;
                const matchesWiki = Boolean(wikiTiddler && sameContent(wikiTiddler, canonicalFromGroup.tiddler));
                const localPending = hasUnsyncedLocalChange(this.wiki, title);
                const draftBlocking = !matchesWiki && hasOpenDraft(title);
                if (!localPending && !draftBlocking) {
                    this.recordWritten("tiddlers", {
                        file: canonicalFromGroup.entry.name, title,
                        size: canonicalFromGroup.entry.size, mtime: canonicalFromGroup.entry.lastModified,
                        hash: canonicalFromGroup.hash, etag: canonicalFromGroup.etag
                    });
                    if (!matchesWiki) {
                        storeInWiki(canonicalFromGroup.tiddler.getFieldStrings());
                        changedTitles.add(title);
                    }
                } else if (!tracked) {
                    this.recordWritten("tiddlers", { file: canonicalFromGroup.entry.name, title, size: -1, mtime: -1, hash: null }, false);
                }
            }

            const extras = canonicalFromGroup ? group.filter(item => item !== canonicalFromGroup) : group;
            for (const extra of extras) {
                if (canonicalTiddler && sameContent(canonicalTiddler, extra.tiddler)) {
                    await storage.delete(`tiddlers/${extra.entry.name}`, expectedFromEntry(extra.entry)).catch(() => {});
                    this.knownDiskFiles.tiddlers.delete(extra.entry.name);
                    continue;
                }
                const { copy, file: copyFile, hash: copyHash, entry: written } = await this.writeConflictTiddler(storage, extra.tiddler, createdTitles);
                const copyTitle: string = copy.fields.title;
                createdTitles.add(copyTitle);
                changedTitles.add(copyTitle);
                this.recordWritten("tiddlers", { file: copyFile, title: copyTitle, size: written.size, mtime: written.lastModified, hash: copyHash, etag: written.etag });
                storeInWiki(copy.getFieldStrings());
                await storage.delete(`tiddlers/${extra.entry.name}`, expectedFromEntry(extra.entry)).catch(() => {});
                this.knownDiskFiles.tiddlers.delete(extra.entry.name);
                alerts.push(`Sync conflict on "${title}" (${extra.entry.name}); kept copy as "${copyTitle}".`);
            }
        }

        if (alerts.length > 0) {
            showConflictAlert(this.wiki, alerts.join(" "));
        }
        return [...changedTitles];
    }

    async writeConflictTiddler(
        storage: WikiStorage,
        tiddler: any,
        extraTitles?: Set<string>
    ): Promise<{ copy: any, file: string, hash: string, entry: StorageEntry }> {
        const triedTitles = new Set<string>();
        for (let attempt = 0; attempt < 16; attempt++) {
            const copy = makeConflictCopy(
                tiddler,
                candidate => this.wiki.tiddlerExists(candidate)
                    || this.tiddlers.has(candidate)
                    || Boolean(extraTitles && extraTitles.has(candidate))
                    || triedTitles.has(candidate)
            );
            const copyTitle: string = copy.fields.title;
            triedTitles.add(copyTitle);
            const { extension, text } = serializeTiddler(copy);
            const { file: copyFile } = this.allocateFile("tiddlers", copyTitle, extension);
            try {
                const entry = await storage.put(`tiddlers/${copyFile}`, text, null);
                const hash = await hash128(text);
                return { copy, file: copyFile, hash, entry };
            } catch (err: any) {
                if (err && err.name === "ConflictError") {
                    this.rememberDiskFile("tiddlers", copyFile);
                    continue;
                }
                throw err;
            }
        }
        throw new Error(`Could not allocate unique conflict file for "${tiddler && tiddler.fields && tiddler.fields.title}".`);
    }

    async claimCollisionOrTrack(storage: WikiStorage, folder: FolderSection, file: string, title: string): Promise<"other" | "same" | "missing"> {
        const clash = await readOrNull(storage, `${folder}/${file}`);
        if (!clash) {
            return "missing";
        }
        const { text } = await readBytesAndText(clash);
        const parsed = deserializeTiddlerFile(file, text);
        if (!parsed || !canReadFromFolder(parsed, folder) || parsed.fields.title !== title) {
            this.rememberDiskFile(folder, file);
            return "other";
        }
        return "same";
    }

    async saveDraft(storage: WikiStorage, tiddler: any): Promise<{ file: string, revision: string }> {
        const title: string = tiddler.fields.title;
        const { extension, text } = serializeTiddler(tiddler);
        for (let attempt = 0; attempt < 8; attempt++) {
            const existing = this.get("drafts", title);
            const { file, previousFile } = this.allocateFile("drafts", title, extension);
            let entry: StorageEntry;
            try {
                entry = existing ? await storage.put(`drafts/${file}`, text) : await storage.put(`drafts/${file}`, text, null);
            } catch (err: any) {
                if (err && err.name === "ConflictError") {
                    if (await this.claimCollisionOrTrack(storage, "drafts", file, title) === "other") {
                        continue;
                    }
                    entry = await storage.put(`drafts/${file}`, text);
                } else {
                    throw err;
                }
            }
            const hash = await hash128(text);
            this.recordWritten("drafts", { file, title, size: entry.size, mtime: entry.lastModified, hash, etag: entry.etag });
            if (previousFile && previousFile !== file) {
                await storage.delete(`drafts/${previousFile}`).catch(() => {});
            }
            return { file, revision: hash };
        }
        throw new Error(`Could not allocate unique draft file for "${title}".`);
    }

    async deleteDraft(storage: WikiStorage, title: string): Promise<void> {
        const tracked = this.get("drafts", title);
        if (!tracked) {
            return;
        }
        await storage.delete(`drafts/${tracked.file}`).catch(err => {
            if (!err || err.name !== "NotFoundError") {
                throw err;
            }
        });
        this.recordDeleted("drafts", title);
    }

    async writeConflictCopy(storage: WikiStorage, tiddler: any, message: string): Promise<any> {
        const { copy, file: copyFile, hash, entry } = await this.writeConflictTiddler(storage, tiddler);
        this.recordWritten("tiddlers", { file: copyFile, title: copy.fields.title, size: entry.size, mtime: entry.lastModified, hash, etag: entry.etag });
        showConflictAlert(this.wiki, message);
        return copy;
    }
}
