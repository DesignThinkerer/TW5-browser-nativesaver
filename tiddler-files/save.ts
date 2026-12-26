/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/save.js
type: application/javascript
module-type: library

Writes and deletes one content tiddler's file in tiddlers/ at the revision expected, keeping the
page's version as a conflict copy when the file changed or was removed elsewhere. Also whether
the wiki file, saved elsewhere, has a version that no tiddler file has.

\*/

import { BACKUP_MARK, canReadFromFolder, deserializeTiddlerFile, extractManifest, hash128, ManifestEntry, manifestIndex, serializeTiddler, tiddlerExtension, tiddlerFileName, tiddlerGroup } from "./format";
import { makeConflictCopy, matchesDiskBase, PendingBase, sameContent, showConflictAlert } from "./conflicts";
import { clearSyncerEntry, expectedFromFile, readBytesAndText, readOrNull, storeIntoWiki, TiddlerFilesStore, WikiStorage } from "./store";

export interface FileContext {
    wiki: any;
    store: TiddlerFilesStore;
    initialTiddlers: Map<string, any>;
    // Set once a tiddler left its file, which cannot be read.
    leftUnreadable?: boolean;
}

// The versions of each tiddler's file that this page replaced or deleted, and the one it left: hashes,
// null for no file.
const replaced = new WeakMap<TiddlerFilesStore, Map<string, { versions: Set<string | null>, left: string | null }>>();

function noteReplaced(store: TiddlerFilesStore, title: string, hash: string | null, left: string | null) {
    const titles = replaced.get(store) || new Map<string, { versions: Set<string | null>, left: string | null }>();
    replaced.set(store, titles);
    const known = titles.get(title);
    titles.set(title, { versions: (known ? known.versions : new Set<string | null>()).add(hash), left });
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
            // A draft opened where the page had no such tiddler: nobody else deleted it.
            if (baseKnown && expectedHash !== null && !(draftBase && !draftBase.baseTiddler)) {
                const copy = await store.writeConflictCopy(storage, tiddler, `"${title}" was deleted elsewhere; saved your edits as a conflict copy.`);
                store.recordDeleted("tiddlers", title);
                storeIntoWiki(wiki, copy.getFieldStrings());
                return { info: {}, revision: "", finish: removeAfter() };
            }
            try {
                const created = await storage.put(`tiddlers/${file}`, text, null);
                store.recordWritten("tiddlers", { file, title, size: created.size, mtime: created.lastModified, hash, etag: created.etag });
                noteReplaced(store, title, null, hash);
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
                ctx.leftUnreadable = !diskTiddler;
                const copy = await store.writeConflictCopy(storage, tiddler, `"${title}" was replaced elsewhere; saved your edits as a conflict copy.`);
                store.recordDeleted("tiddlers", title);
                storeIntoWiki(wiki, copy.getFieldStrings());
                return { info: {}, revision: "", finish: removeAfter(parsedValid) };
            }
            trackedFile = null;
            continue;
        }

        // The page's version that a draft was opened from can have reached the file since.
        const matchesBase = matchesDiskBase(tracked, expectedHash, baseTiddler, diskHash, diskFile.size, diskFile.lastModified, parsedValid)
            || Boolean(draftBase && draftBase.baseTiddler && sameContent(parsedValid, draftBase.baseTiddler));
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
                if (diskHash !== hash) {
                    noteReplaced(store, title, diskHash, hash);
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
            ctx.leftUnreadable = !diskTiddler;
            store.rememberDiskFile("tiddlers", tracked.file);
            store.recordDeleted("tiddlers", title);
            return null;
        }
        if (matchesDiskBase(tracked, expectedHash, baseTiddler, diskHash, diskFile.size, diskFile.lastModified, parsedValid, !draftDelete)) {
            try {
                await storage.delete(`tiddlers/${tracked.file}`, expectedFromFile(diskFile, diskHash));
                store.recordDeleted("tiddlers", title);
                noteReplaced(store, title, diskHash, null);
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

// Whether a page that found the file of `tiddler` changed kept this version as a conflict copy.
async function hasConflictCopy(storage: WikiStorage, tiddler: any): Promise<boolean> {
    const expected = makeConflictCopy(tiddler, () => false).getFieldStrings();
    for (const { name } of await storage.list("tiddlers")) {
        const file = name.includes(" (conflict ") ? await readOrNull(storage, `tiddlers/${name}`) : null;
        const copy = file && deserializeTiddlerFile(name, (await readBytesAndText(file)).text);
        if (copy && sameContent(copy, { ...expected, title: copy.fields.title })) {
            return true;
        }
    }
    return false;
}

// Whether the wiki file, as saved elsewhere, has a tiddler or a deletion that is in no tiddler file:
// a browser that cannot reach the folder, e.g. Firefox, saves its edits there only. `base`: the wiki
// file as this page knew it. `theirs`: as it is now. "yet": the page that saved it writes the files
// too, up to some seconds later, as TiddlyWiki's syncer waits. "files": all of it is in the files,
// but this page does not have it all. A backup put back counts as such: the files have newer versions.
export async function hasContentOfItsOwn({ wiki, store }: FileContext, storage: WikiStorage, { html, base, theirs }: { html: string, base: Map<string, any>, theirs: Map<string, any> }): Promise<boolean | "yet" | "files"> {
    if (html.includes(BACKUP_MARK)) {
        return true;
    }
    const manifest = extractManifest(html);
    if (!manifest) {
        return false;
    }
    let inPage = true;
    const lookup = (title: string) => theirs.get(title) || base.get(title);
    const listed = { tiddlers: new Map<string, ManifestEntry>(), drafts: new Map<string, ManifestEntry>() };
    for (const folder of ["tiddlers", "drafts"] as const) {
        for (const entry of manifestIndex(manifest[folder]).values()) {
            listed[folder].set(entry.title, entry);
        }
    }
    for (const title of new Set([...base.keys(), ...theirs.keys()])) {
        const now = theirs.get(title) || null;
        const group = tiddlerGroup(now || base.get(title), lookup, wiki);
        // A draft that is gone counts for nothing.
        if ((group !== "content" && !(group === "draft" && now))
            || sameContent(now, base.get(title)) || sameContent(now, wiki.tiddlerExists(title) ? wiki.getTiddler(title) : null)) {
            continue;
        }
        const folder = group === "draft" ? "drafts" : "tiddlers";
        inPage = inPage && folder === "drafts";
        // With `snapshot`, the files had it all.
        if (manifest.snapshot) {
            continue;
        }
        const known = listed[folder].get(title);
        // As its file was when the wiki was opened there: not edited since.
        if (now && known && known.hash === await hash128(serializeTiddler(now, known.file).text)) {
            continue;
        }
        const listedHash = known ? known.hash : null;
        // Once this page replaced the version listed, the page that saved the wiki file could write
        // its own as a conflict copy only. Its deletion then did nothing: the file won.
        const ours = manifest.files && folder === "tiddlers" ? replaced.get(store)?.get(title) : undefined;
        const wonHere = Boolean(ours && ours.versions.has(listedHash));
        const filed = (manifest.files && !wonHere && known) || store.get(folder, title) || known;
        const name = filed ? filed.file : tiddlerFileName(title, tiddlerExtension(now));
        const file = await readOrNull(storage, `${folder}/${name}`);
        const read = file && await readBytesAndText(file);
        // A file written since by the page that saved the wiki file has that version, or a later one.
        if (manifest.files && (read ? await hash128(read.bytes) : null) !== (wonHere ? ours!.left : listedHash)) {
            continue;
        }
        if (!sameContent(now, read && deserializeTiddlerFile(name, read.text)) && !(wonHere && (!now || await hasConflictCopy(storage, now)))) {
            return manifest.files ? "yet" : true;
        }
    }
    return inPage ? false : "files";
}
