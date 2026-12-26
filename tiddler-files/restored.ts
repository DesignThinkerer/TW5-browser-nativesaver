/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/restored.js
type: application/javascript
module-type: library

A backup put back in place of the wiki file: its tiddlers are older than their files, which would
undo it as the wiki opens. Asks which ones to keep. With the backup's, the files get its tiddlers.
What the answer replaces is kept in one file, in backups/.

\*/

import { ask, exportWiki, FolderChoice, FolderFile, FolderScan, scanFolder, stopAsking, tracked } from "./adopt";
import { showConflictAlert } from "./conflicts";
import { fileNameKey, hash128, manifestIndex, NodeFolderError, serializeTiddler, tiddlerGroup } from "./format";
import { backupMark } from "./open";
import { reconcileOpening, ReconcileOptions, ReconcileResult } from "./reconcile";
import { ExpectedVersion, FolderSection, WikiStorage } from "./store";

const FOLDERS: FolderSection[] = ["tiddlers", "drafts"];

type Scans = Record<FolderSection, FolderScan>;

// How many tiddlers the files would change, add or delete, as in reconcileOpening. A tiddler whose
// file is there but cannot be read is not deleted.
function changesIn({ wiki, manifest }: ReconcileOptions, scans: Scans): number {
    const lookup = (name: string) => wiki.getTiddler(name);
    let count = 0;
    for (const folder of FOLDERS) {
        const { same, differ, names } = scans[folder];
        const listed = new Set(names.map(fileNameKey));
        const held = new Set([...same, ...differ].map(found => String(found.tiddler.fields.title)));
        for (const { file, title } of manifestIndex(manifest![folder]).values()) {
            if (listed.has(fileNameKey(file))) {
                held.add(title);
            }
        }
        count += differ.length;
        wiki.each((tiddler: any, title: string) => {
            if (!held.has(title) && tiddlerGroup(tiddler, lookup, wiki) === (folder === "tiddlers" ? "content" : "draft")) {
                count++;
            }
        });
    }
    return count;
}

const expectedFrom = (found: FolderFile): ExpectedVersion => ({
    size: found.size, lastModified: found.mtime, sha256: found.hash, ...(found.etag ? { etag: found.etag } : {})
});

// Writes `tiddlers` to one file that the user can import, and gives its path.
async function keepFirst(storage: WikiStorage, tiddlers: any[]): Promise<string> {
    const path = `backups/replaced-tiddlers.${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    await storage.write(path, JSON.stringify(tiddlers.map(tiddler => tiddler.getFieldStrings()), null, 4));
    return path;
}

// The backup wins: its tiddlers replace the newer files. Cut short, the wiki file is still the
// backup, and the next opening asks again.
async function goBack(options: ReconcileOptions, scans: Scans) {
    const { wiki, storage } = options;
    const replaced = FOLDERS.reduce((all: FolderFile[], folder) => all.concat(scans[folder].differ), []);
    let kept = "";
    try {
        kept = replaced.length > 0 ? await keepFirst(storage, replaced.map(found => found.tiddler)) : "";
        await writeBack(options, scans);
    } catch (err: any) {
        const reason = String((err && err.message) || err).replace(/\.$/, "");
        showConflictAlert(wiki, kept ? `Not every file went back to the backup: ${reason}. What they had is in "${kept}". Reload the wiki to choose again.`
            : `The files did not go back to the backup: ${reason}. Reload the wiki to choose again.`);
        throw err;
    }
    if (kept) {
        const one = replaced.length === 1;
        const tiddlers = one ? "The tiddler that this replaced is" : `The ${replaced.length} tiddlers that this replaced are`;
        showConflictAlert(wiki, `The wiki is back at the backup's version. ${tiddlers} in "${kept}". Import that file to get ${one ? "it" : "one"} back.`);
    }
}

// Writes the wiki's tiddlers over their files, and deletes the files of the others.
async function writeBack({ wiki, store, storage }: ReconcileOptions, scans: Scans) {
    for (const folder of FOLDERS) {
        const { same, differ, names } = scans[folder];
        store.resetTracked(folder, [...same, ...differ].map(tracked), names);
        for (const found of differ) {
            const title = String(found.tiddler.fields.title);
            if (!wiki.tiddlerExists(title)) {
                await storage.delete(`${folder}/${found.file}`, expectedFrom(found));
                store.recordDeleted(folder, title);
                continue;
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
    }
    await exportWiki(wiki, store, storage);
}

// The files win. A tiddler changed on both sides gets its conflict copy, as at any opening. A
// draft gets none: one typed in since the backup is kept first. No draft keeps the older version
// of its tiddler in the page: its own check finds the change once it is confirmed.
async function loadNewer(options: ReconcileOptions): Promise<ReconcileResult> {
    const { wiki, storage, manifest } = options;
    const { differ } = await scanFolder(wiki, storage, "drafts");
    const written = new Map([...manifestIndex(manifest!.drafts).values()].map(entry => [entry.title, entry]));
    const typed: any[] = [];
    for (const { tiddler: { fields: { title } } } of differ) {
        const own = wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null;
        const entry = written.get(String(title));
        if (own && !(entry && await hash128(serializeTiddler(own, entry.file).text) === entry.hash)) {
            typed.push(own);
        }
    }
    const kept = typed.length > 0 ? await keepFirst(storage, typed) : "";
    const opened = await reconcileOpening({ ...options, hasOpenDraft: () => false });
    if (kept) {
        const one = typed.length === 1;
        showConflictAlert(wiki, `${one ? "1 draft of the wiki was replaced by a newer one. It is" : `${typed.length} drafts of the wiki were replaced by newer ones. They are`} in "${kept}". Import that file to get ${one ? "it" : "one"} back.`);
    }
    return opened;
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
    const { wiki, storage, manifest } = options;
    if (choice !== "load") {
        const tiddlers = await scanFolder(wiki, storage).catch(err => {
            // The adaptor forgets the manifest: a wiki that is one file has nothing to ask.
            if (err instanceof NodeFolderError) {
                forgetMark();
            }
            throw err;
        });
        const scans: Scans = { tiddlers, drafts: await scanFolder(wiki, storage, "drafts") };
        const own = manifestIndex(manifest!.tiddlers);
        // None of the wiki's files is there: as for any wiki file that comes without them.
        const withFiles = own.size === 0 || scans.tiddlers.names.some(name => own.has(fileNameKey(name)));
        const count = withFiles ? changesIn(options, scans) : 0;
        if (count > 0 && choice === "ask") {
            const changed = count === 1 ? "1 tiddler has" : `${count} tiddlers have`;
            ask(wiki, count, `The wiki file is a backup. ${changed} changed since. See the settings of Native Saver Tiddlers.`, { backup: "yes" });
            return null;
        }
        if (count > 0) {
            await goBack(options, scans);
            forgetMark();
            return { changedTitles: [], needsSnapshot: true, restored: true };
        }
    }
    stopAsking(wiki);
    const opened = await (choice === "load" ? loadNewer(options) : reconcileOpening(options));
    forgetMark();
    return { ...opened, needsSnapshot: true, restored: true };
}
