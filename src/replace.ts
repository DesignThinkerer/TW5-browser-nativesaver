/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/replace.js
type: application/javascript
module-type: library

"Replace", for a wiki file changed elsewhere: the file's version, which is kept first, as a backup or
a download, and which is the only one the save goes over.

\*/
import { timeInName } from "./backups";
import { fileRevision, markedAsBackup } from "./compressed";
import { getSaverStyle, SaverStyle, TWWiki } from "./config";
import { errorName, errorText, SaveError } from "./errors";
import { ensurePermission } from "./files";
import { hasStamp, IsThisPage, isOwnWrite, rememberedWikiFile, SaveLocation } from "./location";

// `kept`: the version kept, or null when there was none to keep. undefined: the save has yet to keep
// it, as a backup. `mark`: its revision mark, or null.
export interface Replace {
    kept?: File | null;
    mark?: string | null;
}

// How the next save treats a wiki file changed elsewhere. It saves over the version that "Replace"
// kept, or, "combine", that "Combine and save" took into this page, only. Either keeps the file's
// version as a backup, where backups are kept.
export type Overwrite = Replace | "combine" | null;

// The mark is read now: Chrome cannot read this version any more once the file has changed.
async function keptVersion(kept: File | null): Promise<Replace> {
    return { kept, mark: kept && await fileRevision(kept).catch(() => null) };
}

// For a save by `replace`, or by "Combine and save" without: the version to keep as a backup, that
// `file` gives. A save that runs again goes over the same one.
export async function versionToKeep(replace: Replace | null, file: () => Promise<File | null>): Promise<File | null> {
    if (replace && replace.kept !== undefined) {
        return replace.kept;
    }
    const version = await file();
    if (replace) {
        Object.assign(replace, await keptVersion(version));
    }
    return version;
}

// The wiki file `handle`, about to be replaced, when it has a version to keep: null when it is
// gone, empty, or as this page last wrote it to `location`.
export async function replacedFile(handle: FileSystemFileHandle, location: SaveLocation | null): Promise<File | null> {
    let file: File;
    try {
        file = await handle.getFile();
    } catch (err) {
        if (errorName(err) === "NotFoundError") {
            return null;
        }
        throw err;
    }
    return file.size === 0 || (location && isOwnWrite(location, file)) ? null : file;
}

// Before "Replace" writes to `location`: whether the wiki file still is the version it kept, or has
// none to keep. With the same size and the same mark, only its time changed, as when a sync tool
// rewrites the file.
export async function isAsKept(location: SaveLocation, { kept, mark }: Replace): Promise<boolean> {
    const now = await replacedFile(location.fileHandle, location);
    return !now || (!!kept && (hasStamp(now, kept) || (now.size === kept.size && !!mark && await fileRevision(now) === mark)));
}

// The wiki file in use or remembered, as it is, when it has a version to keep. `found`: its name in
// the remembered folder, as found when the wiki opened. Asks for Chrome's permission if needed: this
// runs on the click.
async function fileToReplace(wiki: TWWiki, location: SaveLocation | null, isThisPage: IsThisPage, found: string | null): Promise<File | null> {
    if (location) {
        await ensurePermission(location.permissionHandle, true);
        return replacedFile(location.fileHandle, location);
    }
    try {
        const handle = await rememberedWikiFile(wiki, isThisPage, found, true);
        return handle ? await replacedFile(handle, null) : null;
    } catch (err) {
        if (errorName(err) === "NotFoundError") {
            return null;
        }
        throw err;
    }
}

// "Replace" and "Combine and save", on the click: the file's version is kept first. With backups,
// the save keeps it, and this gives undefined; without, or where the server does not list its files
// (`noBackups`), `file` gives it, or null when it has none, and it is downloaded now, and given. If
// it cannot be, nothing is replaced: this throws.
export async function keepFirst(wiki: TWWiki, noBackups: boolean, file: () => Promise<File | null>): Promise<File | null | undefined> {
    if (getSaverStyle(wiki) === SaverStyle.SingleFileVersionBackup && !noBackups) {
        return undefined;
    }
    try {
        const version = await file();
        if (version) {
            await downloadReplaced(version);
        }
        return version;
    } catch (err) {
        throw err instanceof SaveError && err.needs ? err
            : new SaveError(`Not replaced: the file's version could not be downloaded first (${errorText(err)}).`, err);
    }
}

// "Replace", on the click, for the next save. The version is that of `server`, where the wiki is
// saved by PUT, else the wiki file's: see fileToReplace.
export async function prepareReplace(
    wiki: TWWiki, noBackups: boolean, server: { current(): Promise<File | null> } | null, location: SaveLocation | null, isThisPage: IsThisPage, found: string | null
): Promise<Replace> {
    const kept = await keepFirst(wiki, noBackups, () => server ? server.current() : fileToReplace(wiki, location, isThisPage, found));
    return kept === undefined ? {} : keptVersion(kept);
}

// "Replace" without backups, where the plugin writes no other file: downloads `file`, the wiki
// file as it is now, about to be replaced, as notes.replaced-<when it was changed>.html. This
// runs on the click.
async function downloadReplaced(file: File): Promise<void> {
    const link = window.document.createElement("a");
    // A copy in memory: Chrome reads the address after the click, and cannot read a file from
    // getFile() once the save has replaced it. Freed after a minute, by when the download has it.
    const copy = await markedAsBackup(new window.Blob([await file.arrayBuffer()], { type: "text/html" })) as Blob;
    const address = window.URL.createObjectURL(copy);
    window.setTimeout(() => window.URL.revokeObjectURL(address), 60 * 1000);
    link.href = address;
    link.download = `${file.name.replace(/\.html?$/i, "")}.replaced-${timeInName(file.lastModified)}.html`;
    link.click();
}
