/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/reconcile.js
type: application/javascript
module-type: library

Three-way opening reconciliation across the <head> manifest (M), the HTML snapshot tiddlers at
boot (S, including edits saved by another browser or saver such as Firefox or Timimi), pre-unlock
local tab edits (L), and disk files in tiddlers/ and drafts/ (D).

\*/

import { canReadFromFolder, deserializeTiddlerFile, fileNameKey, hash128, ManifestEntry, manifestEntry, manifestIndex, refuseNodeFolder, serializeTiddler, snapshotFingerprintFromTiddlers, tiddlerFileName, TiddlerFilesManifest, tiddlerGroup } from "./format";
import { isSyncToolConflictFile, sameContent, showConflictAlert } from "./conflicts";
import { PrebootHandoff, PrebootReadFile, PrebootScan } from "./open";
import { clearSyncerEntry, expectedFromEntry, expectedFromFile, hasUnsyncedLocalChange, readBytesAndText, readOrNull, StorageEntry, TiddlerFilesStore, WikiStorage } from "./store";

export interface ReconcileOptions {
    wiki: any;
    store: TiddlerFilesStore;
    storage: WikiStorage;
    manifest: TiddlerFilesManifest | null;
    snapshotTiddlers: Map<string, any>;
    snapshotDrafts: Map<string, any>;
    preboot?: PrebootHandoff | null;
    storeInWiki: (fields: Record<string, any>) => void;
    deleteFromWiki: (title: string) => void;
    hasOpenDraft: (title: string) => boolean;
}

// `withoutFiles`: none of the manifest's files is in the folder, and nothing was done.
export interface ReconcileResult { changedTitles: string[]; needsSnapshot: boolean; withoutFiles?: boolean; }

interface ParsedDiskItem { kind: "parsed"; diskEntry: StorageEntry; tiddler: any; title: string; hash: string; etag?: string; syncConflict: boolean; }
interface UnchangedDiskItem { kind: "unchanged"; diskEntry: StorageEntry; mEntry: ManifestEntry; title: string; }
type DiskCandidate = ParsedDiskItem | UnchangedDiskItem;

// A file of the manifest that cannot be read any more, e.g. emptied by a sync tool, or with Git's
// merge markers. Its tiddler is not deleted: the file counts as unchanged. With the manifest's
// size and time, the next opening reads it again.
function unreadableFile(folder: "tiddlers" | "drafts", name: string, mEntry: ManifestEntry): UnchangedDiskItem {
    console.error(`nativesaver-tiddlers: "${folder}/${name}" cannot be read as a tiddler.`);
    return { kind: "unchanged", diskEntry: { kind: "file", name, size: mEntry.size, lastModified: mEntry.mtime }, mEntry, title: mEntry.title };
}

function sameExactFields(a: any, b: any): boolean {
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

// Fails with NodeFolderError where tiddlers/ has what only TiddlyWiki on Node.js reads.
async function listFolderFiles(storage: WikiStorage, folder: "tiddlers" | "drafts"): Promise<StorageEntry[]> {
    try {
        const entries = await storage.list(folder);
        if (folder === "tiddlers") {
            refuseNodeFolder(entries);
        }
        return entries.filter(e => e.kind === "file" && /\.(tid|json)$/i.test(e.name));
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

async function scanStorageAgainstManifest(storage: WikiStorage, manifest: TiddlerFilesManifest): Promise<PrebootScan> {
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
            const m = manifestEntry(mIndex, entry.name);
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

async function reconcileDraftsWithoutManifest(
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

export async function reconcileOpening(options: ReconcileOptions): Promise<ReconcileResult> {
    const { wiki, store, storage, manifest, snapshotTiddlers, snapshotDrafts, preboot, storeInWiki, deleteFromWiki, hasOpenDraft } = options;

    if (preboot && preboot.appliedInBoot) {
        store.resetTracked("tiddlers", preboot.trackedTiddlers || [], preboot.scan.tiddlers.map(e => e.name));
        store.resetTracked("drafts", preboot.trackedDrafts || [], preboot.scan.drafts.map(e => e.name));
        return { changedTitles: [], needsSnapshot: false };
    }

    if (!manifest) {
        const tiddlerChanges = await store.reconcileSyncToolConflicts(storage, storeInWiki, hasOpenDraft);
        const draftChanges = await reconcileDraftsWithoutManifest(wiki, store, storage, storeInWiki);
        return { changedTitles: [...new Set([...tiddlerChanges, ...draftChanges])], needsSnapshot: tiddlerChanges.length > 0 };
    }

    const lookup = (name: string) => wiki.getTiddler(name);
    const scan = preboot ? preboot.scan : await scanStorageAgainstManifest(storage, manifest);
    // The wiki file came to this folder without its tiddler files: its tiddlers are not deleted.
    const ownFiles = manifestIndex(manifest.tiddlers);
    if (ownFiles.size > 0 && !scan.tiddlers.some(e => ownFiles.has(fileNameKey(e.name)))) {
        return { changedTitles: [], needsSnapshot: false, withoutFiles: true };
    }
    const snapshotClean = Boolean(manifest.snapshot && manifest.snapshot === snapshotFingerprintFromTiddlers([...snapshotTiddlers.values(), ...snapshotDrafts.values()]));

    const mTidByKey = manifestIndex(manifest.tiddlers, scan.tiddlers);
    const mTidByTitle = new Map<string, ManifestEntry>();
    for (const entry of mTidByKey.values()) {
        mTidByTitle.set(entry.title, entry);
    }

    const candidatesByTitle = new Map<string, DiskCandidate[]>();
    const addCandidate = (title: string, cand: DiskCandidate) => {
        const list = candidatesByTitle.get(title) || [];
        list.push(cand);
        candidatesByTitle.set(title, list);
    };
    const unreadable = new Map<string, UnchangedDiskItem>();
    for (const diskEntry of scan.tiddlers) {
        const mEntry = manifestEntry(mTidByKey, diskEntry.name);
        const rf = scan.readTiddlers[diskEntry.name];
        if (!rf) {
            if (mEntry && mEntry.hash !== null) {
                addCandidate(mEntry.title, { kind: "unchanged", diskEntry, mEntry, title: mEntry.title });
            }
            continue;
        }
        const parsed = deserializeTiddlerFile(rf.entry.name, rf.text);
        const title = parsed ? String(parsed.fields.title) : "";
        if (!parsed && mEntry && mEntry.hash !== null) {
            unreadable.set(mEntry.title, unreadableFile("tiddlers", diskEntry.name, mEntry));
            candidatesByTitle.set(mEntry.title, candidatesByTitle.get(mEntry.title) || []);
            continue;
        }
        if (!parsed || !canReadFromFolder(parsed, "tiddlers", lookup, wiki) || (wiki.tiddlerExists(title) && tiddlerGroup(wiki.getTiddler(title), lookup, wiki) !== "content")) {
            continue;
        }
        addCandidate(title, { kind: "parsed", diskEntry: rf.entry, tiddler: parsed, title, hash: rf.hash, etag: rf.etag, syncConflict: isSyncToolConflictFile(rf.entry.name) });
    }

    const canonicalByTitle = new Map<string, DiskCandidate>();
    const extraDiskItems: ParsedDiskItem[] = [];
    for (const [title, group] of candidatesByTitle) {
        const mEntry = mTidByTitle.get(title);
        const nonConflict = group.filter(item => !(item.kind === "parsed" && item.syncConflict));
        const canonical = (mEntry && nonConflict.find(item => fileNameKey(item.diskEntry.name) === fileNameKey(mEntry.file)))
            || nonConflict.find(item => fileNameKey(item.diskEntry.name) === fileNameKey(tiddlerFileName(title, ".tid")))
            || nonConflict.find(item => fileNameKey(item.diskEntry.name) === fileNameKey(tiddlerFileName(title, ".json")))
            || nonConflict[0]
            || unreadable.get(title)
            || null;
        if (canonical) {
            canonicalByTitle.set(title, canonical);
        }
        for (const item of group) {
            if (item !== canonical && item.kind === "parsed") {
                extraDiskItems.push(item);
            }
        }
    }

    store.resetTracked("tiddlers", [], scan.tiddlers.map(e => e.name));
    for (const [title, cand] of canonicalByTitle) {
        store.recordWritten("tiddlers", {
            file: cand.diskEntry.name, title, size: cand.diskEntry.size, mtime: cand.diskEntry.lastModified,
            hash: cand.kind === "parsed" ? cand.hash : cand.mEntry.hash, etag: cand.diskEntry.etag
        }, false);
    }

    const ensureParsed = async (cand: DiskCandidate): Promise<ParsedDiskItem | null> => {
        if (cand.kind === "parsed") {
            return cand;
        }
        const file = await readOrNull(storage, `tiddlers/${cand.diskEntry.name}`);
        if (!file) {
            return null;
        }
        const { bytes, text } = await readBytesAndText(file);
        const parsed = deserializeTiddlerFile(cand.diskEntry.name, text);
        if (!parsed || !canReadFromFolder(parsed, "tiddlers", lookup, wiki)) {
            return null;
        }
        const etag = file.etag || cand.diskEntry.etag;
        return {
            kind: "parsed",
            diskEntry: { kind: "file", name: cand.diskEntry.name, size: file.size, lastModified: file.lastModified, ...(etag ? { etag } : {}) },
            tiddler: parsed, title: parsed.fields.title, hash: await hash128(bytes), etag, syncConflict: false
        };
    };

    const currentContent = new Map<string, any>();
    wiki.each((t: any, title: string) => {
        if (tiddlerGroup(t, lookup, wiki) === "content") {
            currentContent.set(title, t);
        }
    });

    const allTitles = new Set<string>([...mTidByTitle.keys(), ...snapshotTiddlers.keys(), ...currentContent.keys(), ...canonicalByTitle.keys()]);
    const changedTitles = new Set<string>();
    const createdConflicts = new Set<string>();
    const alerts: string[] = [];
    let needsSnapshot = !snapshotClean;

    const saveConflict = async (tiddler: any, reason: string) => {
        const { copy, file: copyFile, hash: copyHash, entry: written } = await store.writeConflictTiddler(storage, tiddler, createdConflicts);
        const copyTitle: string = copy.fields.title;
        createdConflicts.add(copyTitle);
        changedTitles.add(copyTitle);
        store.recordWritten("tiddlers", { file: copyFile, title: copyTitle, size: written.size, mtime: written.lastModified, hash: copyHash, etag: written.etag });
        storeInWiki(copy.getFieldStrings());
        alerts.push(reason);
        needsSnapshot = true;
    };

    const resolveBothModified = async (title: string, l: any, diskName: string, size: number, mtime: number, dTid: any, dHash: string, dEtag?: string) => {
        if (sameContent(l, dTid)) {
            clearSyncerEntry(wiki, title);
            if (!sameExactFields(l, dTid)) {
                storeInWiki(dTid.getFieldStrings());
            }
            store.recordWritten("tiddlers", { file: diskName, title, size, mtime, hash: dHash, etag: dEtag });
            needsSnapshot = true;
            return;
        }
        await saveConflict(l, `"${title}" was modified elsewhere; saved your edits as a conflict copy.`);
        clearSyncerEntry(wiki, title);
        storeInWiki(dTid.getFieldStrings());
        store.recordWritten("tiddlers", { file: diskName, title, size, mtime, hash: dHash, etag: dEtag });
        changedTitles.add(title);
    };

    const resolveDiskDeletedVsOurs = async (title: string, l: any) => {
        await saveConflict(l, `"${title}" was deleted elsewhere; saved your edits as a conflict copy.`);
        clearSyncerEntry(wiki, title);
        deleteFromWiki(title);
        store.recordDeleted("tiddlers", title);
        changedTitles.add(title);
    };

    const writeNewSnapshotTiddler = async (tiddler: any) => {
        const title: string = tiddler.fields.title;
        const { extension, text } = serializeTiddler(tiddler);
        const hash = await hash128(text);
        for (let attempt = 0; attempt < 8; attempt++) {
            const { file } = store.allocateFile("tiddlers", title, extension);
            try {
                const created = await storage.put(`tiddlers/${file}`, text, null);
                store.recordWritten("tiddlers", { file, title, size: created.size, mtime: created.lastModified, hash, etag: created.etag });
                needsSnapshot = true;
                return;
            } catch (err: any) {
                if (err && err.name === "ConflictError") {
                    if (await store.claimCollisionOrTrack(storage, "tiddlers", file, title) === "same") {
                        const existing = await readOrNull(storage, `tiddlers/${file}`);
                        if (existing) {
                            const { bytes, text: dText } = await readBytesAndText(existing);
                            const dTid = deserializeTiddlerFile(file, dText);
                            if (dTid && canReadFromFolder(dTid, "tiddlers", lookup)) {
                                await resolveBothModified(title, tiddler, file, existing.size, existing.lastModified, dTid, await hash128(bytes), existing.etag);
                                return;
                            }
                        }
                    }
                    continue;
                }
                throw err;
            }
        }
    };

    for (const title of allTitles) {
        const m = mTidByTitle.get(title) || null;
        const s = snapshotTiddlers.get(title) || null;
        const l = currentContent.get(title) || null;
        let d = canonicalByTitle.get(title) || null;

        // Gone from both the wiki and its snapshot: the deletion is the snapshot's, e.g. made while turned off.
        const localEdited = !sameExactFields(l, s) || (Boolean(l || s) && hasUnsyncedLocalChange(wiki, title));
        // In no file at all, e.g. where the folder has one of two names that differ by case only.
        let snapshotEdited = Boolean(s && !m && !d);
        if (!snapshotClean) {
            if (!m) {
                snapshotEdited = Boolean(s);
            } else if (!s) {
                snapshotEdited = true;
            } else if (m.hash !== null) {
                snapshotEdited = (await hash128(serializeTiddler(s, m.file).text)) !== m.hash;
            } else {
                const dp = d ? await ensureParsed(d) : null;
                snapshotEdited = dp ? !sameContent(s, dp.tiddler) : true;
            }
        }
        const oursChanged = localEdited || snapshotEdited;
        if (oursChanged && d && d === unreadable.get(title)) {
            // Not written over: an edit goes to a conflict copy, as for a file deleted elsewhere.
            d = null;
        }
        const diskChanged = !m ? Boolean(d) : !d ? true : d.kind === "unchanged" ? false : m.hash !== null ? d.hash !== m.hash : Boolean(s && !sameContent(d.tiddler, s));

        if (!oursChanged && !diskChanged) {
            if (d && m && fileNameKey(d.diskEntry.name) !== fileNameKey(m.file)) {
                needsSnapshot = true;
            }
            continue;
        }

        if (!oursChanged && diskChanged) {
            const dp = d ? await ensureParsed(d) : null;
            if (!dp) {
                if (l) {
                    clearSyncerEntry(wiki, title);
                    deleteFromWiki(title);
                }
                store.recordDeleted("tiddlers", title);
                changedTitles.add(title);
                needsSnapshot = true;
                continue;
            }
            if (!(l && sameContent(l, dp.tiddler)) && hasOpenDraft(title)) {
                // The page keeps the version it has, the manifest's, for the draft to be checked against.
                const { size, mtime, hash } = m && m.hash !== null ? m : { size: -1, mtime: -1, hash: null };
                store.recordWritten("tiddlers", { file: dp.diskEntry.name, title, size, mtime, hash }, false);
                continue;
            }
            store.recordWritten("tiddlers", { file: dp.diskEntry.name, title, size: dp.diskEntry.size, mtime: dp.diskEntry.lastModified, hash: dp.hash, etag: dp.etag });
            if (!sameExactFields(l, dp.tiddler)) {
                clearSyncerEntry(wiki, title);
                storeInWiki(dp.tiddler.getFieldStrings());
                changedTitles.add(title);
            }
            needsSnapshot = true;
            continue;
        }

        if (oursChanged && !diskChanged) {
            if (localEdited) {
                continue;
            }
            if (!l) {
                if (d) {
                    const diskFile = await readOrNull(storage, `tiddlers/${d.diskEntry.name}`);
                    if (diskFile) {
                        const { bytes, text: dText } = await readBytesAndText(diskFile);
                        const dHash = await hash128(bytes);
                        const dTid = deserializeTiddlerFile(d.diskEntry.name, dText);
                        if (m && m.hash !== null && dHash !== m.hash && dTid && canReadFromFolder(dTid, "tiddlers", lookup)) {
                            clearSyncerEntry(wiki, title);
                            storeInWiki(dTid.getFieldStrings());
                            store.recordWritten("tiddlers", { file: d.diskEntry.name, title, size: diskFile.size, mtime: diskFile.lastModified, hash: dHash, etag: diskFile.etag });
                            alerts.push(`"${title}" was modified elsewhere before deletion; restored disk version.`);
                            changedTitles.add(title);
                            needsSnapshot = true;
                            continue;
                        }
                        await storage.delete(`tiddlers/${d.diskEntry.name}`, expectedFromFile(diskFile, dHash)).catch(() => {});
                    }
                    store.recordDeleted("tiddlers", title);
                }
                needsSnapshot = true;
                continue;
            }
            if (!d) {
                await writeNewSnapshotTiddler(l);
                continue;
            }
            const diskFile = await readOrNull(storage, `tiddlers/${d.diskEntry.name}`);
            if (!diskFile) {
                await resolveDiskDeletedVsOurs(title, l);
                continue;
            }
            const { bytes, text: dText } = await readBytesAndText(diskFile);
            const dHash = await hash128(bytes);
            const dTid = deserializeTiddlerFile(d.diskEntry.name, dText);
            if (m && m.hash !== null && dHash !== m.hash && dTid && canReadFromFolder(dTid, "tiddlers", lookup)) {
                await resolveBothModified(title, l, d.diskEntry.name, diskFile.size, diskFile.lastModified, dTid, dHash, diskFile.etag);
                continue;
            }
            if (dTid && sameContent(l, dTid)) {
                store.recordWritten("tiddlers", { file: d.diskEntry.name, title, size: diskFile.size, mtime: diskFile.lastModified, hash: dHash, etag: diskFile.etag });
                needsSnapshot = true;
                continue;
            }
            const { extension, text: newText } = serializeTiddler(l);
            const newHash = await hash128(newText);
            const { file: targetFile } = store.allocateFile("tiddlers", title, extension);
            const expected = expectedFromFile(diskFile, dHash);
            if (fileNameKey(targetFile) !== fileNameKey(d.diskEntry.name)) {
                const created = await storage.put(`tiddlers/${targetFile}`, newText, null);
                store.recordWritten("tiddlers", { file: targetFile, title, size: created.size, mtime: created.lastModified, hash: newHash, etag: created.etag });
                await storage.delete(`tiddlers/${d.diskEntry.name}`, expected).catch(() => {});
            } else {
                const updated = await storage.put(`tiddlers/${d.diskEntry.name}`, newText, expected);
                store.recordWritten("tiddlers", { file: d.diskEntry.name, title, size: updated.size, mtime: updated.lastModified, hash: newHash, etag: updated.etag });
            }
            needsSnapshot = true;
            continue;
        }

        if (!l && !d) {
            store.recordDeleted("tiddlers", title);
            needsSnapshot = true;
            continue;
        }
        const dp = d ? await ensureParsed(d) : null;
        if (!l && dp) {
            clearSyncerEntry(wiki, title);
            storeInWiki(dp.tiddler.getFieldStrings());
            store.recordWritten("tiddlers", { file: dp.diskEntry.name, title, size: dp.diskEntry.size, mtime: dp.diskEntry.lastModified, hash: dp.hash, etag: dp.etag });
            alerts.push(`"${title}" was modified elsewhere before deletion; restored disk version.`);
            changedTitles.add(title);
            needsSnapshot = true;
            continue;
        }
        if (!dp) {
            if (l) {
                await resolveDiskDeletedVsOurs(title, l);
            }
            continue;
        }
        await resolveBothModified(title, l, dp.diskEntry.name, dp.diskEntry.size, dp.diskEntry.lastModified, dp.tiddler, dp.hash, dp.etag);
    }

    for (const extra of extraDiskItems) {
        const canonical = wiki.tiddlerExists(extra.title) ? wiki.getTiddler(extra.title) : null;
        if (canonical && sameContent(canonical, extra.tiddler)) {
            await storage.delete(`tiddlers/${extra.diskEntry.name}`, expectedFromEntry(extra.diskEntry)).catch(() => {});
            continue;
        }
        await saveConflict(extra.tiddler, "");
        const copyTitle = [...createdConflicts].at(-1)!;
        alerts[alerts.length - 1] = `Sync conflict on "${extra.title}" (${extra.diskEntry.name}); kept copy as "${copyTitle}".`;
        await storage.delete(`tiddlers/${extra.diskEntry.name}`, expectedFromEntry(extra.diskEntry)).catch(() => {});
    }

    // Reconcile drafts/ without conflict copies: the conflict check runs when a draft is committed.
    const mDraftByKey = manifestIndex(manifest.drafts, scan.drafts);
    const mDraftByTitle = new Map<string, ManifestEntry>();
    for (const entry of mDraftByKey.values()) {
        mDraftByTitle.set(entry.title, entry);
    }
    const diskDraftByTitle = new Map<string, { diskEntry: StorageEntry, parsed?: any, hash: string | null, etag?: string }>();
    for (const diskEntry of scan.drafts) {
        const mEntry = manifestEntry(mDraftByKey, diskEntry.name);
        const rf = scan.readDrafts[diskEntry.name];
        if (!rf) {
            if (mEntry && mEntry.hash !== null) {
                diskDraftByTitle.set(mEntry.title, { diskEntry, hash: mEntry.hash, etag: diskEntry.etag });
            }
            continue;
        }
        const parsed = deserializeTiddlerFile(rf.entry.name, rf.text);
        const title = parsed ? String(parsed.fields.title) : "";
        if (!parsed && mEntry && mEntry.hash !== null && !diskDraftByTitle.has(mEntry.title)) {
            diskDraftByTitle.set(mEntry.title, { diskEntry: unreadableFile("drafts", diskEntry.name, mEntry).diskEntry, hash: mEntry.hash });
        }
        if (parsed && canReadFromFolder(parsed, "drafts", lookup, wiki) && (!wiki.tiddlerExists(title) || tiddlerGroup(wiki.getTiddler(title), lookup, wiki) === "draft")) {
            diskDraftByTitle.set(title, { diskEntry: rf.entry, parsed, hash: rf.hash, etag: rf.etag });
        }
    }

    store.resetTracked("drafts", [], scan.drafts.map(e => e.name));
    for (const [title, item] of diskDraftByTitle) {
        store.recordWritten("drafts", { file: item.diskEntry.name, title, size: item.diskEntry.size, mtime: item.diskEntry.lastModified, hash: item.hash, etag: item.etag }, false);
    }

    const currentDrafts = new Map<string, any>();
    wiki.each((t: any, title: string) => {
        if (tiddlerGroup(t, lookup, wiki) === "draft") {
            currentDrafts.set(title, t);
        }
    });

    for (const title of new Set<string>([...mDraftByTitle.keys(), ...snapshotDrafts.keys(), ...currentDrafts.keys(), ...diskDraftByTitle.keys()])) {
        const m = mDraftByTitle.get(title) || null;
        const s = snapshotDrafts.get(title) || null;
        const l = currentDrafts.get(title) || null;
        const d = diskDraftByTitle.get(title) || null;
        if (!sameExactFields(l, s) || hasUnsyncedLocalChange(wiki, title)) {
            continue;
        }
        const diskChanged = !m ? Boolean(d) : !d ? true : (d.parsed !== undefined && d.hash !== m.hash);
        if (diskChanged) {
            if (!d) {
                if (l) {
                    clearSyncerEntry(wiki, title);
                    deleteFromWiki(title);
                    changedTitles.add(title);
                }
                store.recordDeleted("drafts", title);
                needsSnapshot = true;
            } else if (d.parsed && !sameExactFields(l, d.parsed)) {
                clearSyncerEntry(wiki, title);
                storeInWiki(d.parsed.getFieldStrings());
                changedTitles.add(title);
                needsSnapshot = true;
            }
            continue;
        }
        if (!snapshotClean) {
            const sChanged = !m ? Boolean(s) : !s ? true : (m.hash === null || (await hash128(serializeTiddler(s, m.file).text)) !== m.hash);
            if (sChanged) {
                if (l) {
                    await store.saveDraft(storage, l);
                } else if (d) {
                    await store.deleteDraft(storage, title);
                }
                needsSnapshot = true;
            }
        }
    }

    for (const msg of alerts) {
        showConflictAlert(wiki, msg);
    }
    return { changedTitles: [...changedTitles], needsSnapshot };
}
