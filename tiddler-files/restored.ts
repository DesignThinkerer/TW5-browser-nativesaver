/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/restored.js
type: application/javascript
module-type: library

A backup put back in place of the wiki file: its tiddlers are older than their files, which would
undo it as the wiki opens. Asks which ones to keep. With the backup's, the files get its tiddlers.
With the newer ones, the page gets the files'. What only the other side had is first kept in one
file, in backups/.

\*/

import { ask, exportWiki, FolderChoice, FolderFile, scanFolder, stopAsking, tracked } from "./adopt";
import { showConflictAlert } from "./conflicts";
import { fileNameKey, hash128, ManifestEntry, manifestIndex, NodeFolderError, serializeTiddler, tiddlerGroup } from "./format";
import { backupMark } from "./open";
import { reconcileOpening, ReconcileOptions, ReconcileResult } from "./reconcile";
import { clearSyncerEntry, ExpectedVersion, FolderSection } from "./store";

// tiddlers/ or drafts/, beside a backup.
interface Side {
    folder: FolderSection;
    // The files with the wiki's content, those with other content, and the names of all.
    same: FolderFile[];
    differ: FolderFile[];
    names: string[];
    // The backup's manifest, by title.
    listed: Map<string, ManifestEntry>;
    // Its files that are there and cannot be read: their tiddlers are not deleted.
    unread: ManifestEntry[];
    // The titles that have a file.
    held: Set<string>;
}

const titleOf = (found: FolderFile) => String(found.tiddler.fields.title);

async function sideOf({ wiki, storage, manifest }: ReconcileOptions, folder: FolderSection): Promise<Side> {
    const { same, differ, names } = await scanFolder(wiki, storage, folder);
    const files = [...same, ...differ];
    const read = new Set(files.map(found => found.file));
    const held = new Set(files.map(titleOf));
    const onDisk = new Map([...names.map(name => [fileNameKey(name), name] as const), ...names.map(name => [name, name] as const)]);
    const listed = new Map<string, ManifestEntry>();
    manifestIndex(manifest![folder]).forEach(entry => listed.set(entry.title, entry));
    const unread = [...listed.values()].filter(({ file, title }) => {
        const name = onDisk.get(file) || onDisk.get(fileNameKey(file));
        return name !== undefined && !read.has(name) && !held.has(title);
    });
    unread.forEach(({ title }) => held.add(title));
    return { folder, same, differ, names, listed, unread, held };
}

// The wiki's tiddlers that have no file.
function withoutFile(wiki: any, { folder, held }: Side): any[] {
    const lookup = (name: string) => wiki.getTiddler(name);
    const found: any[] = [];
    wiki.each((tiddler: any, title: string) => {
        if (!held.has(title) && tiddlerGroup(tiddler, lookup, wiki) === (folder === "tiddlers" ? "content" : "draft")) {
            found.push(tiddler);
        }
    });
    return found;
}

function track({ store }: ReconcileOptions, { folder, same, differ, names, unread }: Side) {
    store.resetTracked(folder, [...[...same, ...differ].map(tracked), ...unread], names);
}

const expectedFrom = (found: FolderFile): ExpectedVersion => ({
    size: found.size, lastModified: found.mtime, sha256: found.hash, ...(found.etag ? { etag: found.etag } : {})
});

// Gives a file the wiki's version of its tiddler, or deletes it where the wiki has none. Fails when
// the file has changed since it was read.
async function writeOver({ wiki, store, storage }: ReconcileOptions, folder: FolderSection, found: FolderFile) {
    const title = titleOf(found);
    if (!wiki.tiddlerExists(title)) {
        await storage.delete(`${folder}/${found.file}`, expectedFrom(found));
        store.recordDeleted(folder, title);
        return;
    }
    const { extension, text } = serializeTiddler(wiki.getTiddler(title));
    const { file } = store.allocateFile(folder, title, extension);
    const inPlace = file === found.file;
    const written = await storage.put(`${folder}/${file}`, text, inPlace ? expectedFrom(found) : null);
    store.recordWritten(folder, { file, title, size: written.size, mtime: written.lastModified, hash: await hash128(text), etag: written.etag });
    if (!inPlace) {
        await storage.delete(`${folder}/${found.file}`, expectedFrom(found));
    }
}

// Writes `tiddlers` to one file that the user can import, and gives its path. No file is replaced:
// one written in the same millisecond, e.g. by another tab, has that name.
async function keepFirst({ storage }: ReconcileOptions, tiddlers: any[]): Promise<string> {
    const text = JSON.stringify(tiddlers.map(tiddler => tiddler.getFieldStrings()), null, 4);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    for (let n = 1; ; n++) {
        const path = `backups/replaced-tiddlers.${stamp}${n > 1 ? `-${n}` : ""}.json`;
        try {
            await storage.write(path, text);
            return path;
        } catch (err: any) {
            if (!err || err.name !== "ExistsError" || n > 9) {
                throw err;
            }
        }
    }
}

// Tells that the answer was not carried out. The wiki file is still the backup, and the next
// opening asks again.
function stopped(wiki: any, what: string, err: any, kept = "") {
    const reason = String((err && err.message) || err).replace(/\.$/, "");
    showConflictAlert(wiki, `${what}: ${reason}. ${kept ? `What they had is in "${kept}". ` : ""}Reload the wiki to choose again.`);
}

// The backup wins: its tiddlers replace the newer files.
async function goBack(options: ReconcileOptions, sides: Side[]) {
    const { wiki, store, storage } = options;
    const replaced = sides.reduce((all: FolderFile[], side) => all.concat(side.differ), []);
    let kept = "";
    try {
        kept = replaced.length > 0 ? await keepFirst(options, replaced.map(found => found.tiddler)) : "";
        for (const side of sides) {
            track(options, side);
            for (const found of side.differ) {
                await writeOver(options, side.folder, found);
            }
        }
        await exportWiki(wiki, store, storage);
    } catch (err) {
        stopped(wiki, kept ? "Not every file went back to the backup" : "The files did not go back to the backup", err, kept);
        throw err;
    }
    forgetMark();
    if (kept) {
        const one = replaced.length === 1;
        const tiddlers = one ? "The tiddler that this replaced is" : `The ${replaced.length} tiddlers that this replaced are`;
        showConflictAlert(wiki, `The wiki is back at the backup's version. ${tiddlers} in "${kept}". Import that file to get ${one ? "it" : "one"} back.`);
    }
}

interface LoadPlan {
    // The files the page takes in, and the titles it drops, which have no file any more.
    taken: FolderFile[];
    dropped: string[];
    // The page's versions, edited since the backup, that these replace.
    lost: any[];
    // The files that are still the backup's, of tiddlers edited or deleted in the page.
    written: { folder: FolderSection, found: FolderFile }[];
    // The page's version of each title above, as it was looked at.
    seen: Map<string, any>;
}

async function planLoad({ wiki }: ReconcileOptions, sides: Side[]): Promise<LoadPlan> {
    const plan: LoadPlan = { taken: [], dropped: [], lost: [], written: [], seen: new Map() };
    const [tiddlers] = sides;
    const newer = new Set(tiddlers.differ.map(titleOf));
    const isEdited = async (tiddler: any, entry: ManifestEntry | undefined) =>
        !entry || await hash128(serializeTiddler(tiddler, entry.file).text) !== entry.hash;
    // A draft of a tiddler that the backup does not know, and that comes in: confirmed, it would
    // replace that tiddler without a question.
    const isOfNewTiddler = ({ fields }: any) => fields["draft.of"] !== undefined && [fields["draft.of"], fields["draft.title"]]
        .some(title => newer.has(String(title)) && !(tiddlers.listed.get(String(title)) || { hash: null }).hash);
    for (const side of sides) {
        for (const found of side.differ) {
            const title = titleOf(found);
            const own = wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null;
            const entry = side.listed.get(title);
            plan.seen.set(title, own);
            if (entry && entry.hash === found.hash && !(own && isOfNewTiddler(own))) {
                plan.written.push({ folder: side.folder, found });
                continue;
            }
            plan.taken.push(found);
            if (own && await isEdited(own, entry)) {
                plan.lost.push(own);
            }
        }
        for (const own of withoutFile(wiki, side)) {
            const title = String(own.fields.title);
            const entry = side.listed.get(title);
            // Created in the page since: it gets its file.
            if (!entry && !isOfNewTiddler(own)) {
                continue;
            }
            plan.seen.set(title, own);
            plan.dropped.push(title);
            if (await isEdited(own, entry)) {
                plan.lost.push(own);
            }
        }
    }
    return plan;
}

// The files win. The page changes at once, when nothing can fail any more.
async function loadNewer(options: ReconcileOptions, sides: Side[]) {
    const { wiki, store, storage, storeInWiki, deleteFromWiki } = options;
    let plan: LoadPlan;
    let kept = "";
    try {
        do {
            plan = await planLoad(options, sides);
            kept = plan.lost.length > 0 ? await keepFirst(options, plan.lost) : "";
            // Again when the user went on typing meanwhile.
        } while ([...plan.seen].some(([title, tiddler]) => (wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null) !== tiddler));
    } catch (err) {
        stopped(wiki, "The newer tiddlers were not loaded", err);
        throw err;
    }
    sides.forEach(side => track(options, side));
    plan.taken.forEach(found => storeInWiki(found.tiddler.getFieldStrings()));
    plan.dropped.forEach(title => {
        clearSyncerEntry(wiki, title);
        deleteFromWiki(title);
    });
    forgetMark();
    if (kept) {
        const one = plan.lost.length === 1;
        showConflictAlert(wiki, `The newer tiddlers are loaded. ${one ? "1 tiddler edited here is" : `${plan.lost.length} tiddlers edited here are`} in "${kept}". Import that file to get ${one ? "it" : "one"} back.`);
    }
    for (const { folder, found } of plan.written) {
        await writeOver(options, folder, found);
    }
    await exportWiki(wiki, store, storage);
}

// From now on, the page is a wiki as any other, and its saves are.
function forgetMark() {
    for (let mark = backupMark(window); mark; mark = backupMark(window)) {
        mark.remove();
    }
}

// Opening with a manifest. Resolves to null while the user has not chosen between a backup's
// tiddlers and the newer files. `restored` in the result: the wiki file has to be saved, so that it
// is no longer a backup.
export async function openWithManifest(options: ReconcileOptions, choice: FolderChoice): Promise<ReconcileResult | null> {
    if (!backupMark(window)) {
        return reconcileOpening(options);
    }
    const { wiki } = options;
    let sides: Side[];
    try {
        sides = [await sideOf(options, "tiddlers"), await sideOf(options, "drafts")];
    } catch (err) {
        // The adaptor forgets the manifest: a wiki that is one file has nothing to ask.
        if (err instanceof NodeFolderError) {
            forgetMark();
        }
        throw err;
    }
    // None of the wiki's files is there: as for any wiki file that comes without them.
    const [{ listed, held }] = sides;
    const withFiles = listed.size === 0 || [...listed.keys()].some(title => held.has(title));
    const count = withFiles ? sides.reduce((sum, side) => sum + side.differ.length + withoutFile(wiki, side).length, 0) : 0;
    if (count > 0 && choice === "ask") {
        const changed = count === 1 ? "1 tiddler has" : `${count} tiddlers have`;
        ask(wiki, count, `The wiki file is a backup. ${changed} changed since. See the settings of Native Saver Tiddlers.`, { backup: "yes" });
        return null;
    }
    if (count > 0) {
        await (choice === "load" ? loadNewer : goBack)(options, sides);
        return { changedTitles: [], needsSnapshot: true, restored: true };
    }
    stopAsking(wiki);
    const opened = await reconcileOpening(options);
    forgetMark();
    return { ...opened, needsSnapshot: true, restored: true };
}
