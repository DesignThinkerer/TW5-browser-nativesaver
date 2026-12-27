/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/conflict.js
type: application/javascript
module-type: library

The check before a save: whether the wiki file has changes this page does not have.

\*/
import { CHECK_CONSISTENCY_FIELD, getSaverStyle, logDebug, SaverStyle, setting, TWWiki, UNIQUE_PLUGIN_ID } from "./config";
import { isServedFromFS, reloadOpensFile } from "./page";
import { pageIsServedFrom } from "./server";
import { ConflictHelp, errorName, goneMessage, SaveError } from "./errors";
import { FileStamp, followWikiFileName, IsThisPage, isOwnWrite, knownWikiFileName, locationName, SaveLocation } from "./location";
import { readRememberedHandle } from "./remembered";
import { ServerWiki } from "./put";
import { ensurePermission, stillExists, writeFile } from "./files";
import { BackupPlace, Backups, placeIn, placeOf } from "./backups";
import { isAsKept, keepFirst, Overwrite, replacedFile, versionToKeep } from "./replace";
import { handleStorage } from "./storage";
import { SaverState, SaverStatus } from "./status";
import { ChangeReport } from "./merge";
import type { PreparedTabSave } from "./peer-save";
import { TabSync } from "./tabs";
import { fileRevision, REVISION_META, REVISION_SEARCH_BYTES, startRevision, textRevision } from "./compressed";
export { REVISION_SEARCH_BYTES, startRevision, textRevision };

// Leeway for file times that are rounded or come from a slightly different clock.
const CLOCK_TOLERANCE_MS = 2000;

// Every save of the wiki carries a revision mark at the top of its <head>:
//     <meta name="tw-nativesaver-revision" content="20261129101500000">
// TiddlyWiki writes it, from the plugin's revision-mark tiddler (tagged
// $:/tags/RawMarkupWikified/TopHead), with the time of the save; the saver only reads it.
// TiddlyWiki 5.2.1 left that tiddler out of saves, which is why the plugin needs 5.2.2. A page
// opened from that file carries the same mark. Before the first save to a remembered file, the
// mark at the start of the file is compared with the page's own: if they differ, the file has
// changes that this page doesn't have (saved from another tab, or the page is an older copy,
// such as a demo served by a website). Only the start of the file is read.

// The revision mark of the page that was opened, or null if it has none.
function pageRevision(): string | null {
    const meta = window.document && window.document.querySelector(`meta[name="${REVISION_META}"]`);
    return meta ? meta.getAttribute("content") : null;
}

// The message when the file's mark differs from the page's, or null when they match. Without a
// mark on either side, nothing can be told: the time-based check decides.
function revisionConflict(name: string, saved: string | null, page: string | null): string | null {
    if ((saved === null && page === null) || saved === page) {
        return null;
    }
    logDebug("The file has revision %o, this page %o", saved, page);
    return `"${name}" has changes that this page does not have.`;
}

// The check and the write that follows it run under a lock shared by the tabs of the site (Web
// Locks), one tab at a time. Otherwise two tabs that save at the same moment could both find the
// file as they expect it, and the second write would replace the first without asking. The
// lock is named after the wiki file, not the page: pages saving the same file take turns, and
// other wikis on the site, such as all pages opened from disk, do not wait. Two wikis whose
// files have the same name share a lock, which is the safe side.
const saveLockName = (fileName: string) => `browser-nativesaver-${UNIQUE_PLUGIN_ID}-${fileName.toLowerCase()}`;
// How long a save waits for the tab that holds the lock.
const SAVE_LOCK_WAIT_MS = 30 * 1000;

// How long another tab may take, once the file has its save, to tell of it: it can first ask the
// server for the file's ETag, and delete old backups.
const SAVE_TOLD_MS = 1000;
// How long a page may take, once it saved the wiki file, to write the tiddler files: TiddlyWiki
// hands an edit over after a second, and a background tab's timers wait up to a second more.
const FILES_WRITTEN_MS = 3000;

// Runs `save` once no other tab is checking or writing the wiki file named `fileName`. Chrome
// frees the lock when `save` is over, or its tab is closed. Where the browser has no locks, or
// refuses them, `save` runs right away.
export async function withNamedSaveLock<T>(fileName: string, save: () => Promise<T>): Promise<T> {
    const locks = window.navigator && window.navigator.locks;
    if (!locks) {
        return save();
    }
    let started = false;
    const waiting = new AbortController();
    const timer = window.setTimeout(() => waiting.abort(), SAVE_LOCK_WAIT_MS);
    try {
        return await locks.request(saveLockName(fileName), { signal: waiting.signal }, () => {
            started = true;
            window.clearTimeout(timer);
            return save();
        });
    } catch (err) {
        if (started) {
            throw err;
        }
        if (errorName(err) === "AbortError") {
            throw new SaveError("Another tab is still saving this wiki.", err);
        }
        logDebug("Saving without the lock shared by the tabs: %o", err);
        return await save();
    } finally {
        window.clearTimeout(timer);
    }
}

export function withSaveLock<T>(location: SaveLocation, save: () => Promise<T>): Promise<T> {
    return withNamedSaveLock(location.fileHandle.name, save);
}

// Calls `look` when the page comes back into view, or its window gets the focus: the wiki file
// may have changed meanwhile, saved in another tab or by a sync tool. Not again while it runs:
// switching back to a tab gives both events.
export function onPageShown(look: () => Promise<void>) {
    let looking = false;
    const shown = () => {
        if (!looking && window.document.visibilityState === "visible") {
            looking = true;
            look().catch(err => logDebug("Could not look at the wiki file: %o", err)).then(() => { looking = false; });
        }
    };
    window.document.addEventListener("visibilitychange", shown);
    window.addEventListener("focus", shown);
}

// Where the wiki saves, as the saver knows it: the file on the page's server, the location in
// use, else the remembered file or folder, unless it is not to be used.
export interface SavesTo {
    server: ServerWiki | null;
    location: SaveLocation | null;
    useRemembered: boolean;
    // The wiki file's name in the remembered folder, as found when the wiki opened, or null.
    wikiFile: string | null;
    isThisPage: IsThisPage;
}

// Whether all that the wiki file has is in the tiddler files too. "not yet": its page may still write
// them. "not in page": it is, and this page does not have it all.
export type ContentOnly = boolean | "not yet" | "not in page";

// Compares the wiki file with what this page knows of it.
export class ConflictCheck {
    // When this page was opened, and the revision of its content (the opened page's mark, then
    // each save's): a remembered file is compared with these before its first save.
    private pageOpenedAt: number;
    private revision: string | null;
    // The last version whose tiddlers this page has, for the other tabs: they take its edits as made
    // over that one.
    private inPage: string | null;
    // The file stamp adopted by "Combine and save" (or a verified content-only snapshot) before a write.
    private adopted: { lastModified: number, size: number } | null = null;
    // After "Combine and save" took the file's version in, and until the save: the revision this
    // page had before, which the other tabs still have.
    combinedFrom: string | null | undefined = undefined;
    // Whether the page that saved the wiki file may still write what makes it a conflict.
    filesDue = false;

    constructor(
        private wiki: TWWiki,
        private canIgnoreContent: () => boolean = () => false,
        private contentOnlyInFile: (file: File) => Promise<ContentOnly> = async () => false
    ) {
        this.pageOpenedAt = (window.performance && window.performance.timeOrigin) || Date.now();
        this.revision = this.inPage = pageRevision();
    }

    canIgnoreContentChanges(): boolean {
        return this.canIgnoreContent();
    }

    // Whether all that the wiki file, changed elsewhere, has is in the tiddler files too: this page
    // then goes on from that version.
    async acceptContentOnly(file: File, location?: SaveLocation): Promise<boolean> {
        const only = this.canIgnoreContent() && await this.contentOnlyInFile(file);
        this.filesDue = only === "not yet";
        if (!only || this.filesDue) {
            return false;
        }
        this.revision = await fileRevision(file);
        if (only !== "not in page") {
            this.inPage = this.revision;
        }
        this.adopted = { lastModified: file.lastModified, size: file.size };
        if (location) {
            location.stamp = null;
            location.unverified = false;
        }
        return true;
    }

    // Runs `run`, which checks the wiki file, and once more when that found a conflict that the
    // tiddler files may settle soon. Outside the lock: the other page needs it to write them.
    async onceFilesWritten<T>(run: () => Promise<T>): Promise<T> {
        this.filesDue = false;
        try {
            return await run();
        } catch (err) {
            if (!this.filesDue) {
                throw err;
            }
        }
        await new Promise(resolve => window.setTimeout(resolve, FILES_WRITTEN_MS));
        return run();
    }

    shouldCheck() {
        // On unless explicitly turned off, matching the checkbox default.
        return setting(this.wiki, CHECK_CONSISTENCY_FIELD) !== "no";
    }

    // After a save of `text`: the file now holds this revision.
    saved(text: string) {
        this.revision = this.inPage = textRevision(text);
        this.adopted = null;
        this.combinedFrom = undefined;
    }

    currentRevision(): string | null {
        return this.inPage;
    }

    // After another synced tab saved: this tab already received its tiddler edits, so the saved
    // file's revision, ETag and stamp are now expected here too.
    adoptPeerSave(
        revision: string | null,
        stamp: { lastModified: number, size: number } | null,
        server: ServerWiki | null,
        location: SaveLocation | null,
        serverVersion: { etag: string | null, size: number | null } | null
    ) {
        this.revision = this.inPage = revision;
        this.adopted = null;
        this.combinedFrom = undefined;
        if (server && serverVersion) {
            server.adoptPeer(serverVersion.etag, serverVersion.size);
        } else if (location && stamp) {
            location.stamp = stamp;
            location.unverified = false;
        } else if (stamp) {
            this.adopted = stamp;
        }
    }

    forget() {
        this.adopted = null;
    }

    // Refuses to save over a file that someone else changed: since this tab's last write, or,
    // for the first save of a remembered file or of a folder's file, since this page was opened.
    // A file just chosen in the file picker is not checked: the user picked it to be overwritten.
    // A file with the same revision mark as this page holds what this page has, even if
    // something rewrote it, such as a sync tool.
    // Gives whether the file is as this tab last wrote it, untouched since.
    async check(location: SaveLocation): Promise<boolean> {
        const file = await location.fileHandle.getFile();
        // An empty file, such as one created for this save, has no changes to lose.
        if (file.size === 0) {
            logDebug("The wiki file is empty, so saving is safe");
            return false;
        }
        const stamp = location.stamp || this.adopted;
        if (stamp) {
            // Another size is another content, whatever the mark says: a text editor or a script
            // leaves the mark as it was. With the same size and this page's mark, only the time
            // changed, as when a sync tool rewrites the file.
            const sameSize = file.size === stamp.size;
            const sameTime = file.lastModified === stamp.lastModified;
            if (!sameSize || (!sameTime && !(await this.hasSameRevision(file)))) {
                if (location.dirHandle && await this.acceptContentOnly(file, location)) {
                    return false;
                }
                logDebug("Expected file stamp %o but found %o", stamp, { lastModified: file.lastModified, size: file.size });
                // This page has saved changes of its own, so it is not just the website's version.
                throw new SaveError(`"${location.fileHandle.name}" was changed elsewhere since this tab last saved it.`, undefined, "conflict",
                    await this.conflictHelp(file, location, false));
            }
        } else if (location.unverified) {
            const fresh = !location.writtenFiles.has(location.fileHandle.name);
            const saved = await fileRevision(file);
            if (this.sameRevision(saved)) {
                logDebug("The wiki file has this page's revision, so saving is safe");
                return false;
            }
            const conflict = this.revisionConflict(location.fileHandle.name, saved);
            if (conflict) {
                if (location.dirHandle && await this.acceptContentOnly(file, location)) {
                    return false;
                }
                throw new SaveError(conflict, undefined, "conflict", await this.conflictHelp(file, location, fresh));
            }
            if (file.lastModified > this.pageOpenedAt + CLOCK_TOLERANCE_MS) {
                if (location.dirHandle && await this.acceptContentOnly(file, location)) {
                    return false;
                }
                logDebug("File modified at %o, page opened at %o", file.lastModified, this.pageOpenedAt);
                throw new SaveError(`"${location.fileHandle.name}" was changed after this page was opened.`, undefined, "conflict",
                    await this.conflictHelp(file, location, fresh));
            }
        }
        logDebug("The wiki file is as expected, so saving is safe");
        return isOwnWrite(location, file);
    }

    // After "Combine and save" took `file`, the wiki file as read, into this page: this page has
    // its content, so the next save goes over that version only, on `server` or at `location`.
    async adopt(file: File, server: ServerWiki | null, location: SaveLocation | null) {
        const revision = await fileRevision(file);
        this.combinedFrom = this.combinedFrom === undefined ? this.inPage : this.combinedFrom;
        this.revision = this.inPage = revision;
        const stamp = { lastModified: file.lastModified, size: file.size };
        this.adopted = null;
        if (server) {
            server.adopt(file);
        } else if (location) {
            location.stamp = stamp;
        } else {
            this.adopted = stamp;
        }
    }

    // The check and the save of `text` to `location`, run under the lock shared by the tabs: no
    // prompt, question or picker in here.
    async checkAndWrite(location: SaveLocation, text: string, overwrite: Overwrite, backups: Backups) {
        const checkConsistency = this.shouldCheck();
        const replace = overwrite === "combine" ? null : overwrite;
        const untouched = checkConsistency && !replace && await this.check(location) && !overwrite;
        const write = async (afterBackups?: boolean) => {
            // Changed again since "Replace" kept its version, it is checked as at any save. The
            // others look again when the backups came first, which can take seconds.
            if (checkConsistency && (replace ? !(await isAsKept(location, replace)) : afterBackups)) {
                await this.check(location);
            }
            await writeFile(location.fileHandle, text);
        };
        if (location.style === SaverStyle.SingleFileVersionBackup) {
            // The version "Combine and save" took in is this page's own now, and is kept still.
            const file = () => replacedFile(location.fileHandle, replace ? location : null);
            await backups.saveWith(placeOf(location), text, overwrite ? () => versionToKeep(replace, file) : null, untouched, write);
        } else {
            await write();
        }
        // Only remember what the file looks like once the new content is actually on disk. Without a
        // stamp, the next check goes by the mark.
        this.saved(text);
        location.stamp = null;
        location.unverified = this.revision !== null;
        if (checkConsistency) {
            const written = await location.fileHandle.getFile();
            // Another version may have come right after the write.
            if (this.revision === null || await this.hasSameRevision(written).catch(() => false)) {
                location.stamp = { lastModified: written.lastModified, size: written.size };
                location.unverified = false;
            }
        }
        location.writtenFiles.set(location.fileHandle.name, location.stamp);
    }

    // What a conflict over `file`, at `where`, means for this page (see ConflictHelp). `fresh`:
    // the page has not saved to the file, so it may be the website's version of a wiki whose
    // saved version is the file.
    private async conflictHelp(file: File, where: { fileHandle: FileSystemFileHandle, dirHandle?: FileSystemDirectoryHandle }, fresh: boolean): Promise<ConflictHelp> {
        const read = () => where.fileHandle.getFile();
        if (reloadOpensFile(where.fileHandle.name, where.dirHandle && where.dirHandle.name) && !(await this.isNotPageFile(file))) {
            return { reload: true, website: false, file: read };
        }
        if (isServedFromFS()) {
            return { reload: false, website: false, file: read };
        }
        const served = await pageIsServedFrom(file);
        return { reload: served, website: fresh && !served, file: read };
    }

    // Whether `file` cannot be the file this page was opened from, whatever its name: it was
    // changed before the page was opened, so the page would have its mark.
    private async isNotPageFile(file: File): Promise<boolean> {
        return file.lastModified < this.pageOpenedAt - CLOCK_TOLERANCE_MS && await fileRevision(file) !== pageRevision();
    }

    // Whether `file` has the revision mark of this page's content.
    async hasSameRevision(file: File): Promise<boolean> {
        return this.sameRevision(await fileRevision(file));
    }

    // Whether `mark`, read from the wiki file, is the revision mark of this page's content.
    sameRevision(mark: string | null): boolean {
        return mark !== null && mark === this.revision;
    }

    // The message when `saved`, the mark of the wiki file `name`, differs from this page's, or
    // null when they match, or neither side has one.
    revisionConflict(name: string, saved: string | null): string | null {
        return revisionConflict(name, saved, this.revision);
    }

    // Outside a save, e.g. when the page comes back into view: the conflict a save would find
    // now, or null. Asks nothing: a file Chrome does not allow yet, and any failure, are left to
    // the next save.
    async changedElsewhere(where: SavesTo, tabs: TabSync): Promise<SaveError | null> {
        const conflict = await this.lookForChange(where);
        if (!conflict || !tabs.followsAnother()) {
            return conflict;
        }
        // The file can have a save of another tab before that tab tells of it.
        await new Promise(resolve => window.setTimeout(resolve, SAVE_TOLD_MS));
        return this.lookForChange(where);
    }

    private async lookForChange({ server, location, useRemembered, wikiFile, isThisPage }: SavesTo): Promise<SaveError | null> {
        try {
            if (server) {
                await this.onceFilesWritten(() => server.check(this));
            } else if (location) {
                if (await location.permissionHandle.queryPermission({ mode: "readwrite" }) === "granted") {
                    await this.onceFilesWritten(() => this.check(location));
                }
            } else if (useRemembered) {
                const style = getSaverStyle(this.wiki);
                const handle = await readRememberedHandle(this.wiki);
                if (handle && handle.kind === (style === SaverStyle.SingleFile ? "file" : "directory") && await handle.queryPermission({ mode: "readwrite" }) === "granted") {
                    const name = handle.kind === "directory" ? await knownWikiFileName(handle as FileSystemDirectoryHandle, this.wiki, isThisPage, wikiFile) : null;
                    await this.onceFilesWritten(async () => {
                        const conflict = await this.openingConflict(handle, style, name);
                        if (conflict) {
                            throw new SaveError(conflict.message, undefined, "conflict", conflict.help);
                        }
                    });
                }
            }
        } catch (err) {
            return err instanceof SaveError && err.needs === "conflict" ? err : null;
        }
        return null;
    }

    checkFolderLocation(location: SaveLocation, isThisPage: IsThisPage): Promise<SaveError | null> {
        if (!this.shouldCheck()) {
            return Promise.resolve(null);
        }
        return this.lookForChange({ server: null, location, useRemembered: false, wikiFile: location.fileHandle.name, isThisPage });
    }

    // On opening the wiki: the conflict message, and what it means for this page, if the
    // remembered file has changes that this page doesn't have, or null. Any failure leaves it to the check before the first save.
    // `wikiFile` is the wiki file's name in a remembered folder, or null when it cannot be told.
    async openingConflict(handle: FileSystemHandle, style: SaverStyle, wikiFile: string | null): Promise<{ message: string, help: ConflictHelp } | null> {
        try {
            if (style !== SaverStyle.SingleFile && !wikiFile) {
                return null;
            }
            const dirHandle = style === SaverStyle.SingleFile ? undefined : handle as FileSystemDirectoryHandle;
            const fileHandle = dirHandle ? await dirHandle.getFileHandle(wikiFile!) : handle as FileSystemFileHandle;
            const file = await fileHandle.getFile();
            // An empty file has no changes to lose.
            const message = file.size === 0 ? null : this.revisionConflict(fileHandle.name, await fileRevision(file));
            if (message && dirHandle && await this.acceptContentOnly(file)) {
                return null;
            }
            return message ? { message, help: await this.conflictHelp(file, { fileHandle, dirHandle }, true) } : null;
        } catch (err) {
            logDebug("Could not check the remembered file's revision: %o", err);
            return null;
        }
    }

    // On opening the wiki with a remembered file or folder matching `style`: checks its permission,
    // whether it still exists, and whether it already has changes this page lacks.
    async inspectRemembered(handle: FileSystemHandle, style: SaverStyle, isThisPage: IsThisPage, canCheckNow: () => boolean): Promise<{
        state: SaverState;
        gone: boolean;
        rememberedPlace: BackupPlace | null;
        backupsIn: BackupPlace | null;
        changes?: Partial<SaverStatus>;
        help?: ConflictHelp;
    }> {
        const permission = await handle.queryPermission({ mode: "readwrite" });
        const wikiFile = style === SaverStyle.SingleFile ? null : await knownWikiFileName(handle as FileSystemDirectoryHandle, this.wiki, isThisPage);
        const file = wikiFile ? `${handle.name}/${wikiFile}` : handle.name;
        let state: SaverState = permission === "granted" ? "ready" : "allow";
        const checkNow = state === "ready" && canCheckNow();
        const gone = checkNow && !(await stillExists(handle));
        let rememberedPlace: BackupPlace | null = null;
        let backupsIn: BackupPlace | null = null;
        if (checkNow && !gone && wikiFile) {
            const dir = handle as FileSystemDirectoryHandle;
            rememberedPlace = placeIn(dir, wikiFile, handleStorage(dir));
            backupsIn = style === SaverStyle.SingleFileVersionBackup ? rememberedPlace : null;
        }
        const found = checkNow && !gone && this.shouldCheck() ? await this.openingConflict(handle, style, wikiFile) : null;
        // One that the tiddler files may settle soon: the saver looks again once they are written.
        const conflict = this.filesDue ? null : found;
        if (!canCheckNow()) {
            rememberedPlace = null;
            backupsIn = null;
            return { state, gone: false, rememberedPlace, backupsIn };
        }
        if (gone) {
            return { state: "choose", gone: true, rememberedPlace, backupsIn, changes: { state: "choose", file: "", remembered: "no", permission, error: goneMessage(handle.name) } };
        }
        if (conflict) {
            state = "conflict";
        }
        const changes: Partial<SaverStatus> = {
            state, file, remembered: "yes", permission,
            ...(conflict ? { error: conflict.message, "can-reload": conflict.help.reload ? "yes" : "no", "website-version": conflict.help.website ? "yes" : "" } : {})
        };
        return { state, gone: false, rememberedPlace, backupsIn, changes, help: conflict ? conflict.help : undefined };
    }

    // On opening the wiki: inspects the PUT server or remembered handle matching the current save style.
    async inspectOpening(server: ServerWiki | null, hasPickers: boolean, isThisPage: IsThisPage, canCheckNow: () => boolean): Promise<{
        state: SaverState;
        gone: boolean;
        rememberedPlace: BackupPlace | null;
        backupsIn: BackupPlace | null;
        changes?: Partial<SaverStatus>;
        help?: ConflictHelp;
    }> {
        const style = getSaverStyle(this.wiki);
        if (server) {
            const shown = await server.open(this, canCheckNow() && this.shouldCheck());
            return {
                state: shown.state, gone: false, rememberedPlace: null,
                backupsIn: style === SaverStyle.SingleFileVersionBackup ? server.backupPlace : null,
                changes: shown,
                help: shown.state === "conflict" ? { reload: true, website: false, file: () => server.current() } : undefined
            };
        }
        const handle = hasPickers ? await readRememberedHandle(this.wiki) : null;
        const expectedKind = style === SaverStyle.SingleFile ? "file" : "directory";
        if (handle && handle.kind === expectedKind) {
            return this.inspectRemembered(handle, style, isThisPage, canCheckNow);
        }
        return { state: hasPickers ? "choose" : "unsupported", gone: false, rememberedPlace: null, backupsIn: null };
    }

    async prepareCombine(changes: ChangeReport, noBackups: boolean, server: ServerWiki | null, location: SaveLocation | null, handle: FileSystemHandle | null): Promise<boolean> {
        if (handle) {
            await ensurePermission(handle, true);
        }
        const file = await changes.combine(async version => { await keepFirst(this.wiki, noBackups, async () => version); });
        if (!file) {
            return false;
        }
        await this.adopt(file, server, location);
        return true;
    }

    async writeToLocation(
        location: SaveLocation,
        text: string,
        interactive: boolean,
        overwrite: Overwrite,
        isThisPage: IsThisPage,
        backups: Backups,
        onRename: (next: SaveLocation) => void,
        onGone: () => Promise<void>
    ): Promise<void> {
        try {
            const followed = await followWikiFileName(location, this.wiki, isThisPage, interactive);
            if (followed !== location) {
                location = followed;
                onRename(followed);
            }
            await ensurePermission(location.permissionHandle, interactive);
            await this.onceFilesWritten(() => withSaveLock(location, () => this.checkAndWrite(location, text, overwrite, backups)));
        } catch (err) {
            if (errorName(err) !== "NotFoundError") {
                throw err;
            }
            // The file or its folder was moved or deleted: ask for a new one, without an alert.
            await onGone();
            throw new SaveError(goneMessage(locationName(location)), err, "choose");
        }
    }

    finishTabSave(tabs: TabSync, preparedSave: PreparedTabSave, server: ServerWiki | null, location: SaveLocation | null, statusFile: string, savedAt: string): void {
        const file = server ? server.name : (location ? locationName(location) : statusFile);
        const finish = (canReload: boolean) => tabs.finishSave(preparedSave, true, {
            revision: this.currentRevision(),
            stamp: location && location.stamp ? { ...location.stamp } : null,
            serverVersion: server ? server.snapshotVersion() : null,
            file,
            remembered: Boolean(location && location.remembered),
            canReload,
            savedAt
        });
        if (server || !preparedSave.codeChanged || !location) {
            finish(Boolean(server));
        } else {
            location.fileHandle.getFile().then(pageIsServedFrom).catch(() => false).then(finish);
        }
    }
}
