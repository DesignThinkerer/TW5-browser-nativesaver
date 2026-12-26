/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/save.js
type: application/javascript
module-type: library

Writes and deletes one content tiddler's file in tiddlers/ at the revision expected, keeping the
page's version as a conflict copy when the file changed or was removed elsewhere.

\*/

import { canReadFromFolder, deserializeTiddlerFile, hash128, serializeTiddler } from "./format";
import { makeConflictCopy, matchesDiskBase, PendingBase, sameContent, showConflictAlert } from "./conflicts";
import { clearSyncerEntry, expectedFromFile, readBytesAndText, readOrNull, storeIntoWiki, TiddlerFilesStore, WikiStorage } from "./store";

export interface FileContext {
    wiki: any;
    store: TiddlerFilesStore;
    initialTiddlers: Map<string, any>;
}

export interface SaveOutcome {
    info: Record<string, any>;
    revision: string;
    finish: (() => void) | null;
}

// The page can change a tiddler again while its conflict is dealt with. That version gets a
// conflict copy too, which the syncer then saves, before the page takes the file's version.
// `saved`: the version that has its copy, or null for a deletion.
function keepLaterEdit(ctx: FileContext, title: string, saved: any | null, fromFile: any | null) {
    const { wiki, store } = ctx;
    const later = wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null;
    if (later && !sameContent(later, saved) && !sameContent(later, fromFile)) {
        wiki.addTiddler(makeConflictCopy(later, name => wiki.tiddlerExists(name) || Boolean(store.get("tiddlers", name))));
    }
}

export async function saveContentFile(ctx: FileContext, storage: WikiStorage, tiddler: any, draftBase: PendingBase | null): Promise<SaveOutcome> {
    const { wiki, store, initialTiddlers } = ctx;
    const title: string = tiddler.fields.title;
    const { extension, text } = serializeTiddler(tiddler);
    const hash = await hash128(text);
    const tracked = store.get("tiddlers", title);
    const baseKnown = draftBase ? draftBase.tracked : Boolean(tracked);
    const expectedHash = draftBase ? draftBase.baseHash : (tracked ? tracked.hash : null);
    const baseTiddler = draftBase ? draftBase.baseTiddler : (initialTiddlers.get(title) || null);
    let trackedFile = tracked ? tracked.file : null;
    initialTiddlers.delete(title);

    const removeAfter = (restore?: any): (() => void) => () => {
        keepLaterEdit(ctx, title, tiddler, null);
        clearSyncerEntry(wiki, title);
        wiki.deleteTiddler(title);
        if (restore && !wiki.tiddlerExists(restore.fields.title)) {
            storeIntoWiki(wiki, restore.getFieldStrings());
        }
    };

    for (let attempt = 0; attempt < 8; attempt++) {
        const { file } = store.allocateFile("tiddlers", title, extension);
        const checkFile = trackedFile || file;
        const diskFile = await readOrNull(storage, `tiddlers/${checkFile}`);
        if (!diskFile) {
            if (baseKnown && expectedHash !== null) {
                const copy = await store.writeConflictCopy(storage, tiddler, `"${title}" was deleted elsewhere; saved your edits as a conflict copy.`);
                store.recordDeleted("tiddlers", title);
                storeIntoWiki(wiki, copy.getFieldStrings());
                return { info: {}, revision: "", finish: removeAfter() };
            }
            try {
                const created = await storage.put(`tiddlers/${file}`, text, null);
                store.recordWritten("tiddlers", { file, title, size: created.size, mtime: created.lastModified, hash, etag: created.etag });
                return { info: { file }, revision: hash, finish: null };
            } catch (err: any) {
                if (err && err.name === "ConflictError") {
                    const kind = await store.claimCollisionOrTrack(storage, "tiddlers", file, title);
                    trackedFile = kind === "same" ? file : null;
                    continue;
                }
                throw err;
            }
        }

        const { bytes, text: diskText } = await readBytesAndText(diskFile);
        const diskHash = await hash128(bytes);
        const diskTiddler = deserializeTiddlerFile(checkFile, diskText);
        const parsedValid = diskTiddler && canReadFromFolder(diskTiddler, "tiddlers") ? diskTiddler : null;

        if (!parsedValid || parsedValid.fields.title !== title) {
            store.rememberDiskFile("tiddlers", checkFile);
            if (trackedFile && baseKnown && expectedHash !== null) {
                const copy = await store.writeConflictCopy(storage, tiddler, `"${title}" was replaced elsewhere; saved your edits as a conflict copy.`);
                store.recordDeleted("tiddlers", title);
                storeIntoWiki(wiki, copy.getFieldStrings());
                return { info: {}, revision: "", finish: removeAfter(parsedValid) };
            }
            trackedFile = null;
            continue;
        }

        const matchesBase = matchesDiskBase(tracked, expectedHash, baseTiddler, diskHash, diskFile.size, diskFile.lastModified, parsedValid);
        if (matchesBase || sameContent(parsedValid, tiddler)) {
            const expected = expectedFromFile(diskFile, diskHash);
            try {
                if (checkFile !== file) {
                    const created = await storage.put(`tiddlers/${file}`, text, null);
                    store.recordWritten("tiddlers", { file, title, size: created.size, mtime: created.lastModified, hash, etag: created.etag });
                    await storage.delete(`tiddlers/${checkFile}`, expected).catch(() => {});
                } else {
                    const updated = await storage.put(`tiddlers/${file}`, text, expected);
                    store.recordWritten("tiddlers", { file, title, size: updated.size, mtime: updated.lastModified, hash, etag: updated.etag });
                }
                return { info: { file }, revision: hash, finish: null };
            } catch (err: any) {
                if (err && err.name === "ConflictError") {
                    if (checkFile !== file && await store.claimCollisionOrTrack(storage, "tiddlers", file, title) === "same") {
                        trackedFile = file;
                    }
                    continue;
                }
                throw err;
            }
        }

        const copy = await store.writeConflictCopy(storage, tiddler, `"${title}" was modified elsewhere; saved your edits as a conflict copy.`);
        store.recordWritten("tiddlers", { file: checkFile, title, size: diskFile.size, mtime: diskFile.lastModified, hash: diskHash, etag: diskFile.etag });
        storeIntoWiki(wiki, copy.getFieldStrings());
        const finish = () => {
            keepLaterEdit(ctx, title, tiddler, parsedValid);
            storeIntoWiki(wiki, parsedValid.getFieldStrings());
        };
        return { info: { file: checkFile }, revision: diskHash, finish };
    }
    throw new Error(`Could not save "${title}" cleanly after resolving collisions.`);
}

// Resolves to a function restoring the file's version when it changed elsewhere before the delete.
export async function deleteContentFile(ctx: FileContext, storage: WikiStorage, title: string, draftDelete: PendingBase | null): Promise<(() => void) | null> {
    const { wiki, store, initialTiddlers } = ctx;
    const tracked = store.get("tiddlers", title);
    const baseTiddler = draftDelete ? draftDelete.baseTiddler : (initialTiddlers.get(title) || null);
    initialTiddlers.delete(title);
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
        return () => {
            keepLaterEdit(ctx, title, null, parsedValid);
            storeIntoWiki(wiki, parsedValid.getFieldStrings());
        };
    }
    return null;
}
