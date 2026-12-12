/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/remove.js
type: application/javascript
module-type: library

Deletes the file of a deleted tiddler when it is still the version this page knew. A file changed
elsewhere is kept, and its tiddler comes back.

\*/

import { canReadFromFolder, deserializeTiddlerFile, hash128 } from "./format";
import { matchesDiskBase, PendingBase, showConflictAlert } from "./conflicts";
import { expectedFromFile, readBytesAndText, readOrNull, storeIntoWiki, TiddlerFilesStore, WikiStorage } from "./store";

// Resolves with what to do once the syncer is told the tiddler is deleted: put the file's version
// back into the wiki, or nothing.
export async function deleteContentFile(
    wiki: any,
    store: TiddlerFilesStore,
    storage: WikiStorage,
    title: string,
    draftDelete: PendingBase | null,
    baseTiddler: any | null
): Promise<(() => void) | null> {
    const tracked = store.get("tiddlers", title);
    if (!tracked) {
        store.recordDeleted("tiddlers", title);
        return null;
    }
    const expectedHash = draftDelete ? draftDelete.baseHash : tracked.hash;
    for (let attempt = 0; attempt < 2; attempt++) {
        const diskFile = await readOrNull(storage, `tiddlers/${tracked.file}`);
        if (!diskFile) {
            store.recordDeleted("tiddlers", title);
            return null;
        }
        const { bytes, text: diskText } = await readBytesAndText(diskFile);
        const diskHash = await hash128(bytes);
        const diskTiddler = deserializeTiddlerFile(tracked.file, diskText);
        const parsedValid = diskTiddler && canReadFromFolder(diskTiddler, "tiddlers") ? diskTiddler : null;
        if (!parsedValid || parsedValid.fields.title !== title) {
            store.rememberDiskFile("tiddlers", tracked.file);
            store.recordDeleted("tiddlers", title);
            return null;
        }
        if (matchesDiskBase(tracked, expectedHash, baseTiddler, diskHash, diskFile.size, diskFile.lastModified, parsedValid, !draftDelete)) {
            try {
                await storage.delete(`tiddlers/${tracked.file}`, expectedFromFile(diskFile, diskHash));
                store.recordDeleted("tiddlers", title);
                return null;
            } catch (err: any) {
                if (err && err.name === "NotFoundError") {
                    store.recordDeleted("tiddlers", title);
                    return null;
                }
                if (err && err.name === "ConflictError" && attempt === 0) {
                    continue;
                }
                throw err;
            }
        }
        store.recordWritten("tiddlers", { file: tracked.file, title, size: diskFile.size, mtime: diskFile.lastModified, hash: diskHash, etag: diskFile.etag });
        showConflictAlert(wiki, `"${title}" was modified elsewhere before deletion; restored disk version.`);
        return () => storeIntoWiki(wiki, parsedValid.getFieldStrings());
    }
    return null;
}
