/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/scan.js
type: application/javascript
module-type: library

Lists tiddlers/ and drafts/, reads the files that differ from a manifest, and takes in the drafts
of a folder when no manifest says what changed.

\*/

import { canReadFromFolder, deserializeTiddlerFile, fileNameKey, hash128, ManifestEntry, manifestIndex, TiddlerFilesManifest, tiddlerGroup } from "./format";
import { isSyncToolConflictFile } from "./conflicts";
import { PrebootReadFile, PrebootScan } from "./open";
import { hasUnsyncedLocalChange, readBytesAndText, readOrNull, StorageEntry, TiddlerFilesStore, WikiStorage } from "./store";

export function sameExactFields(a: any, b: any): boolean {
    if (a === b) {
        return true;
    }
    if (!a || !b) {
        return !a && !b;
    }
    const fa: Record<string, string> = a.getFieldStrings({ exclude: ["bag"] });
    const fb: Record<string, string> = b.getFieldStrings({ exclude: ["bag"] });
    const keys = Object.keys(fa);
    return keys.length === Object.keys(fb).length && keys.every(k => Object.prototype.hasOwnProperty.call(fb, k) && fa[k] === fb[k]);
}

export async function listFolderFiles(storage: WikiStorage, folder: "tiddlers" | "drafts"): Promise<StorageEntry[]> {
    try {
        return (await storage.list(folder)).filter(e => e.kind === "file" && /\.(tid|json)$/i.test(e.name));
    } catch (err: any) {
        if (err && err.name === "NotFoundError") {
            return [];
        }
        throw err;
    }
}

function matchesManifestEntry(entry: StorageEntry, m: ManifestEntry | undefined): boolean {
    if (!m || m.hash === null || entry.size !== m.size) {
        return false;
    }
    if (entry.etag && /^"[0-9a-f]{64}"$/.test(entry.etag)) {
        return entry.etag.slice(1, 33) === m.hash;
    }
    return m.mtime > 0 && entry.lastModified === m.mtime;
}

export async function scanStorageAgainstManifest(storage: WikiStorage, manifest: TiddlerFilesManifest): Promise<PrebootScan> {
    const [tiddlersList, draftsList] = await Promise.all([listFolderFiles(storage, "tiddlers"), listFolderFiles(storage, "drafts")]);
    const readChanged = async (
        folder: "tiddlers" | "drafts",
        listing: StorageEntry[],
        mIndex: Map<string, ManifestEntry>,
        checkSync: boolean
    ) => {
        const vanished = new Set<string>();
        const readMap: Record<string, PrebootReadFile> = Object.create(null);
        for (const entry of listing) {
            const m = mIndex.get(fileNameKey(entry.name));
            if (!(checkSync && isSyncToolConflictFile(entry.name)) && matchesManifestEntry(entry, m)) {
                continue;
            }
            const file = await readOrNull(storage, `${folder}/${entry.name}`);
            if (!file) {
                vanished.add(entry.name);
                continue;
            }
            const { bytes, text } = await readBytesAndText(file);
            const hash = await hash128(bytes);
            const etag = file.etag || entry.etag;
            const updated: StorageEntry = { kind: "file", name: entry.name, size: file.size, lastModified: file.lastModified, ...(etag ? { etag } : {}) };
            readMap[entry.name] = { entry: updated, bytes, text, hash, ...(etag ? { etag } : {}) };
        }
        const alive = listing.filter(e => !vanished.has(e.name)).map(e => (readMap[e.name] ? readMap[e.name].entry : e));
        return { alive, readMap };
    };
    const [tRes, dRes] = await Promise.all([
        readChanged("tiddlers", tiddlersList, manifestIndex(manifest.tiddlers), true),
        readChanged("drafts", draftsList, manifestIndex(manifest.drafts), false)
    ]);
    return { backend: "handle", tiddlers: tRes.alive, drafts: dRes.alive, readTiddlers: tRes.readMap, readDrafts: dRes.readMap };
}

export async function reconcileDraftsWithoutManifest(
    wiki: any,
    store: TiddlerFilesStore,
    storage: WikiStorage,
    storeInWiki: (fields: Record<string, any>) => void
): Promise<string[]> {
    const diskDrafts = await listFolderFiles(storage, "drafts");
    store.setKnownDiskFiles("drafts", diskDrafts.map(e => e.name));
    const lookup = (name: string) => wiki.getTiddler(name);
    const changed: string[] = [];
    for (const entry of diskDrafts) {
        const tracked = store.allTitles("drafts").map(t => store.get("drafts", t)!).find(t => fileNameKey(t.file) === fileNameKey(entry.name));
        if (tracked && tracked.size === entry.size && tracked.mtime === entry.lastModified && tracked.hash !== null) {
            continue;
        }
        const file = await readOrNull(storage, `drafts/${entry.name}`);
        if (!file) {
            continue;
        }
        const { bytes, text } = await readBytesAndText(file);
        const parsed = deserializeTiddlerFile(entry.name, text);
        const title = parsed ? String(parsed.fields.title) : "";
        if (!parsed || !canReadFromFolder(parsed, "drafts", lookup, wiki) || (wiki.tiddlerExists(title) && tiddlerGroup(wiki.getTiddler(title), lookup, wiki) !== "draft")) {
            store.rememberDiskFile("drafts", entry.name);
            continue;
        }
        if (hasUnsyncedLocalChange(wiki, title)) {
            continue;
        }
        store.recordWritten("drafts", { file: entry.name, title, size: file.size, mtime: file.lastModified, hash: await hash128(bytes), etag: file.etag || entry.etag });
        const current = wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null;
        if (!sameExactFields(current, parsed)) {
            storeInWiki(parsed.getFieldStrings());
            changed.push(title);
        }
    }
    return changed;
}
