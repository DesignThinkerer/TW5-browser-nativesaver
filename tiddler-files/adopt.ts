/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/adopt.js
type: application/javascript
module-type: library

Turning tiddler files on for a wiki whose page has no manifest: writes every content tiddler and
draft into tiddlers/ and drafts/, resuming an export cut short, and asks once before loading a
folder that already has other tiddler files (e.g. those of another wiki): the files then win,
and the wiki's differing versions are kept as conflict copies. A folder with what only TiddlyWiki
on Node.js reads is left as it is (refuseNodeFolder).

\*/

import { canReadFromFolder, deserializeTiddlerFile, fileNameKey, hash128, refuseNodeFolder, serializeTiddler, tiddlerFileName, tiddlerGroup } from "./format";
import { isSyncToolConflictFile, keepInBackups, sameContent, showConflictAlert } from "./conflicts";
import { ReconcileOptions, ReconcileResult } from "./reconcile";
import { FolderSection, readBytesAndText, readOrNull, StorageEntry, TiddlerFilesStore, TrackedFile, WikiStorage } from "./store";

export const LOAD_FILES_STATE = "$:/temp/plugins/theophile.dev/nativesaver-tiddlers/load-files";

export type FolderChoice = "ask" | "load" | "keep";

// Asks once: the state the settings read, with their two buttons, and an alert that sends there.
export function ask(wiki: any, count: number, message: string, fields: Record<string, string> = {}) {
    stopAsking(wiki);
    const alert = showConflictAlert(wiki, message);
    wiki.addTiddler({ title: LOAD_FILES_STATE, count: String(count), text: "ask", alert, ...fields });
}

export function stopAsking(wiki: any) {
    const asked = wiki.getTiddler(LOAD_FILES_STATE);
    if (asked) {
        if (asked.fields.alert) {
            wiki.deleteTiddler(asked.fields.alert);
        }
        wiki.deleteTiddler(LOAD_FILES_STATE);
    }
}

export interface FolderFile { file: string; tiddler: any; hash: string; size: number; mtime: number; etag?: string; }
export interface FolderScan { same: FolderFile[]; differ: FolderFile[]; names: string[]; }

const BATCH = 16;

async function inBatches<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
    for (let i = 0; i < items.length; i += BATCH) {
        await Promise.all(items.slice(i, i + BATCH).map(run));
    }
}

// The file TiddlyWiki on Node.js would give the title wins over other files holding it.
function preferredFile(title: string, a: string, b: string): boolean {
    const rank = (file: string) => {
        const key = fileNameKey(file);
        return key === fileNameKey(tiddlerFileName(title, ".tid")) ? 0 : key === fileNameKey(tiddlerFileName(title, ".json")) ? 1 : 2;
    };
    return rank(a) !== rank(b) ? rank(a) < rank(b) : a < b;
}

// Reads every tiddler file a page may take in: `same` holds the wiki's content already, `differ`
// would change or add a tiddler, `names` are those of all the files. Sync tools' conflicted copies
// are left to the store. Fails with NodeFolderError, before it reads a file, in a folder with what
// only TiddlyWiki on Node.js reads.
export async function scanFolder(wiki: any, storage: WikiStorage, folder: FolderSection = "tiddlers"): Promise<FolderScan> {
    let entries: StorageEntry[];
    try {
        entries = await storage.list(folder);
    } catch (err: any) {
        if (err && err.name === "NotFoundError") {
            return { same: [], differ: [], names: [] };
        }
        throw err;
    }
    if (folder === "tiddlers") {
        refuseNodeFolder(entries);
    }
    const lookup = (name: string) => wiki.getTiddler(name);
    const files = entries.filter(e => e.kind === "file" && /\.(tid|json)$/i.test(e.name) && !isSyncToolConflictFile(e.name));
    const byTitle = new Map<string, FolderFile>();
    await inBatches(files, async entry => {
        const file = await readOrNull(storage, `${folder}/${entry.name}`);
        if (!file) {
            return;
        }
        const { bytes, text } = await readBytesAndText(file);
        const tiddler = deserializeTiddlerFile(entry.name, text);
        if (!tiddler || !canReadFromFolder(tiddler, folder, lookup, wiki)) {
            return;
        }
        const title = String(tiddler.fields.title);
        const found: FolderFile = { file: entry.name, tiddler, hash: await hash128(bytes), size: file.size, mtime: file.lastModified, etag: file.etag || entry.etag };
        const previous = byTitle.get(title);
        if (!previous || preferredFile(title, found.file, previous.file)) {
            byTitle.set(title, found);
        }
    });
    const scan: FolderScan = { same: [], differ: [], names: entries.filter(e => e.kind === "file").map(e => e.name) };
    for (const [title, found] of [...byTitle].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
        const current = wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null;
        // No file replaces code of the wiki, as at any opening: it is left as it is.
        if (current && tiddlerGroup(current, lookup, wiki) !== (folder === "tiddlers" ? "content" : "draft")) {
            continue;
        }
        const same = current && sameContent(current, found.tiddler);
        (same ? scan.same : scan.differ).push(found);
    }
    return scan;
}

export const tracked = (found: FolderFile): TrackedFile => ({
    file: found.file, title: String(found.tiddler.fields.title), size: found.size, mtime: found.mtime, hash: found.hash,
    ...(found.etag ? { etag: found.etag } : {})
});

// The files win: each tiddler they change keeps the wiki's version as a conflict copy, in a file too.
export async function loadFolder(wiki: any, store: TiddlerFilesStore, storage: WikiStorage, scan: FolderScan, storeInWiki: (fields: Record<string, any>) => void): Promise<string[]> {
    const lookup = (name: string) => wiki.getTiddler(name);
    const changed: string[] = [];
    const copyTitles = new Set<string>();
    for (const found of scan.same) {
        store.recordWritten("tiddlers", tracked(found));
    }
    for (const found of scan.differ) {
        const title = String(found.tiddler.fields.title);
        const current = wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null;
        if (current && tiddlerGroup(current, lookup, wiki) === "content" && !sameContent(current, found.tiddler)) {
            const { copy, file, hash, entry } = await store.writeConflictTiddler(storage, current, copyTitles);
            const copyTitle = String(copy.fields.title);
            copyTitles.add(copyTitle);
            store.recordWritten("tiddlers", { file, title: copyTitle, size: entry.size, mtime: entry.lastModified, hash, etag: entry.etag });
            storeInWiki(copy.getFieldStrings());
            changed.push(copyTitle);
        }
        store.recordWritten("tiddlers", tracked(found));
        storeInWiki(found.tiddler.getFieldStrings());
        changed.push(title);
    }
    if (copyTitles.size > 0) {
        showConflictAlert(wiki, `Loaded ${scan.differ.length} tiddler files. The wiki's version of ${copyTitles.size} of them is kept as a conflict copy.`);
    }
    return changed;
}

// Writes each content tiddler and draft that has no file yet, a batch of files at a time. A name
// taken meanwhile, e.g. by another tab exporting too, is kept when it holds the same tiddler.
export async function exportWiki(wiki: any, store: TiddlerFilesStore, storage: WikiStorage): Promise<number> {
    const lookup = (name: string) => wiki.getTiddler(name);
    const content: any[] = [];
    const drafts: any[] = [];
    wiki.each((tiddler: any, title: string) => {
        const group = tiddlerGroup(tiddler, lookup, wiki);
        if (group === "content" && !store.get("tiddlers", title)) {
            content.push(tiddler);
        } else if (group === "draft" && !store.get("drafts", title)) {
            drafts.push(tiddler);
        }
    });
    let written = 0;
    for (let i = 0; i < content.length; i += BATCH) {
        const batch = content.slice(i, i + BATCH).map(tiddler => {
            const title = String(tiddler.fields.title);
            const { extension, text } = serializeTiddler(tiddler);
            const { file } = store.allocateFile("tiddlers", title, extension);
            store.recordWritten("tiddlers", { file, title, size: -1, mtime: -1, hash: null }, false);
            return { tiddler, title, file, text };
        });
        await Promise.all(batch.map(async ({ tiddler, title, file, text }) => {
            try {
                const created = await storage.put(`tiddlers/${file}`, text, null);
                store.recordWritten("tiddlers", { file, title, size: created.size, mtime: created.lastModified, hash: await hash128(text), etag: created.etag });
                written++;
            } catch (err: any) {
                store.recordDeleted("tiddlers", title, false);
                if (!err || err.name !== "ConflictError") {
                    throw err;
                }
                const disk = await readOrNull(storage, `tiddlers/${file}`);
                const { bytes, text: diskText } = disk ? await readBytesAndText(disk) : { bytes: null, text: "" };
                const parsed = disk ? deserializeTiddlerFile(file, diskText) : null;
                if (disk && bytes && parsed && parsed.fields.title === title && sameContent(parsed, tiddler)) {
                    store.recordWritten("tiddlers", { file, title, size: disk.size, mtime: disk.lastModified, hash: await hash128(bytes), etag: disk.etag });
                } else {
                    store.rememberDiskFile("tiddlers", file);
                }
            }
        }));
    }
    for (const draft of drafts) {
        await store.saveDraft(storage, draft);
        written++;
    }
    return written;
}

// The drafts of the folder replace those of the wiki, which are first kept in one file, in backups/.
async function takeDrafts({ wiki, store, storage, storeInWiki }: ReconcileOptions): Promise<string[]> {
    const { same, differ, names } = await scanFolder(wiki, storage, "drafts");
    store.setKnownDiskFiles("drafts", names);
    same.forEach(found => store.recordWritten("drafts", tracked(found)));
    // Not a file this page wrote: the page's draft is newer.
    const taken = differ.map(found => ({ found, title: String(found.tiddler.fields.title) })).filter(({ found, title }) => {
        const entry = store.get("drafts", title);
        return !entry || entry.hash !== found.hash;
    });
    const own = (title: string) => wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null;
    let seen: any[], lost: any[], kept: string;
    do {
        seen = taken.map(({ title }) => own(title));
        lost = seen.filter((current, i) => current && !sameContent(current, taken[i].found.tiddler));
        kept = lost.length > 0 ? await keepInBackups(storage, lost) : "";
        // Again when the user went on typing meanwhile.
    } while (seen.some((current, i) => own(taken[i].title) !== current));
    for (const { found } of taken) {
        store.recordWritten("drafts", tracked(found));
        storeInWiki(found.tiddler.getFieldStrings());
    }
    if (kept) {
        const one = lost.length === 1;
        showConflictAlert(wiki, `The folder's version of ${one ? "1 draft" : `${lost.length} drafts`} replaced the wiki's. The wiki's ${one ? "is" : "are"} in "${kept}". Import that file to get ${one ? "it" : "one"} back.`);
    }
    return taken.map(({ title }) => title);
}

// Opening without a manifest. Resolves to null while the user has not chosen to load the files
// that would change the wiki, or chose to keep the wiki's version for this visit. Fails as
// scanFolder does, with nothing written.
export async function openWithoutManifest(options: ReconcileOptions, choice: FolderChoice): Promise<ReconcileResult | null> {
    const { wiki, store, storage, storeInWiki } = options;
    if (choice === "keep") {
        return null;
    }
    const scan = await scanFolder(wiki, storage);
    if (scan.differ.length > 0 && choice !== "load") {
        const files = scan.differ.length === 1 ? "1 tiddler file" : `${scan.differ.length} tiddler files`;
        ask(wiki, scan.differ.length, `The wiki's folder has ${files} that would change the wiki. See the settings of Native Saver Tiddlers.`);
        return null;
    }
    stopAsking(wiki);
    const loaded = await loadFolder(wiki, store, storage, scan, storeInWiki);
    const copies = await store.reconcileSyncToolConflicts(storage, storeInWiki, options.hasOpenDraft);
    const drafts = await takeDrafts(options);
    await exportWiki(wiki, store, storage);
    return { changedTitles: [...new Set([...loaded, ...copies, ...drafts])], needsSnapshot: true };
}
