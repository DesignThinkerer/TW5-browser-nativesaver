/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/restored.js
type: application/javascript
module-type: library

A backup put back in place of the wiki file: its tiddlers are older than their files, which would
undo it as the wiki opens. Asks which ones to keep. With the backup's, the files get its tiddlers,
and what they had is kept in one file, in backups/.

\*/

import { ask, exportWiki, FolderChoice, FolderFile, FolderScan, scanFolder, stopAsking, tracked } from "./adopt";
import { showConflictAlert } from "./conflicts";
import { fileNameKey, hash128, manifestIndex, serializeTiddler, tiddlerGroup } from "./format";
import { backupMark } from "./open";
import { reconcileOpening, ReconcileOptions, ReconcileResult } from "./reconcile";
import { ExpectedVersion, FolderSection } from "./store";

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

// The backup wins: writes its tiddlers over their files, and deletes the files of the others. Cut
// short, the wiki file is still the backup, and the next opening asks again.
async function goBack({ wiki, store, storage }: ReconcileOptions, scans: Scans) {
    const replaced = FOLDERS.reduce((all: FolderFile[], folder) => all.concat(scans[folder].differ), []);
    const kept = `backups/replaced-tiddlers.${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    if (replaced.length > 0) {
        await storage.write(kept, JSON.stringify(replaced.map(found => found.tiddler.getFieldStrings()), null, 4));
    }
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
    if (replaced.length > 0) {
        const tiddlers = replaced.length === 1 ? "The tiddler that this replaced is" : `The ${replaced.length} tiddlers that this replaced are`;
        showConflictAlert(wiki, `The wiki is back at the backup's version. ${tiddlers} in "${kept}". Import that file to get ${replaced.length === 1 ? "it" : "one"} back.`);
    }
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
        const scans: Scans = { tiddlers: await scanFolder(wiki, storage), drafts: await scanFolder(wiki, storage, "drafts") };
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
    const opened = await reconcileOpening(options);
    forgetMark();
    return { ...opened, needsSnapshot: true, restored: true };
}
