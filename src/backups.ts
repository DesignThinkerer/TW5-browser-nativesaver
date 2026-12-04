/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/backups.js
type: application/javascript
module-type: library

The wiki's dated backups: their names, which ones to delete, and their list in the settings.

\*/
import { logDebug, setting, TWWiki } from "./config";
import { hasFilePath, isServedFromFS, pageFileName, pageIsServedFrom } from "./page";
import { errorName } from "./errors";
import { ensurePermission, hasFile, writeFile } from "./files";
import { isOwnWrite, SaveLocation } from "./location";
import { SaverStatus } from "./status";
import { loaderWiki } from "./loader";

declare const $tw: any;

const BACKUP_FOLDER_NAME = "backups";
const BACKUPS_TO_KEEP_FIELD = "backups-to-keep";
const DEFAULT_BACKUPS_TO_KEEP = 20;
const MINUTES_BETWEEN_BACKUPS_FIELD = "minutes-between-backups";
const DEFAULT_MINUTES_BETWEEN_BACKUPS = 10;
// The settings list the wiki's backups, each a tiddler under this prefix: its file name, the time
// of its save, its size, and an address that opens it. At most this many, the newest.
const BACKUP_LIST_PREFIX = "$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/";
const MAX_LISTED_BACKUPS = 100;
// How many times the page's web server is asked whether it serves the chosen folder, at most.
const MAX_SERVED_CHECKS = 2;
// The settings show them with TiddlyWiki's tree macro, as the sidebar's Explorer shows tiddlers,
// so each is titled by its path from the chosen folder: <prefix>notes/backups/wiki/<file name>.
// The macro keeps a folder closed until the tiddler <this prefix><path of the folder> says "show".
const TREE_STATE_PREFIX = "$:/state/tree/";
const MINUTE_MS = 60 * 1000;
// Backups are named after their wiki and the save time, in UTC:
// notes.2026-11-29T10-15-00-000Z.html. Only these are ever listed or deleted.
const BACKUP_TIME = "\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z";
const BACKUP_TIME_AND_EXTENSION = new RegExp(`^${BACKUP_TIME}\\.html$`);

// Whether `name` is one of this wiki's backups: `prefix` (the wiki's name), a dot, and the time.
function isOwnBackup(name: string, prefix: string): boolean {
    return name.startsWith(prefix + ".") && BACKUP_TIME_AND_EXTENSION.test(name.slice(prefix.length + 1));
}

// A setting that is a whole number, such as how many dated backups to keep (0 keeps all), or
// `fallback` when it is not one.
function wholeNumber(wiki: TWWiki, field: string, fallback: number): number {
    const value = setting(wiki, field).trim();
    return /^\d+$/.test(value) ? Number(value) : fallback;
}

// The backup file name for a save at `time`: the wiki's name, then the time in UTC, sortable, and
// valid on every system.
function backupName(time: number, prefix: string): string {
    return `${prefix}.${timeInName(time)}.html`;
}

function timeInName(time: number): string {
    return new Date(time).toISOString().replace(/:/g, "-").replace(".", "-");
}

// "Replace" in one-file mode, where the plugin can write no other file: downloads the wiki file
// as it is now, about to be replaced, as notes.replaced-<when it was changed>.html. Asks for
// Chrome's permission if needed: this runs on the click. Nothing is downloaded when the file is
// gone, empty, or as this page last wrote it to `location`.
export async function downloadReplaced(handle: FileSystemFileHandle, location: SaveLocation | null): Promise<void> {
    await ensurePermission(handle, true);
    let file: File;
    try {
        file = await handle.getFile();
    } catch (err) {
        if (errorName(err) === "NotFoundError") {
            return;
        }
        throw err;
    }
    if (file.size === 0 || (location && isOwnWrite(location, file))) {
        return;
    }
    const link = window.document.createElement("a");
    // A copy in memory: Chrome reads the address after the click, and cannot read a file from
    // getFile() once the save has replaced it. Freed after a minute, by when the download has it.
    const copy = new window.Blob([await file.arrayBuffer()], { type: "text/html" });
    const address = window.URL.createObjectURL(copy);
    window.setTimeout(() => window.URL.revokeObjectURL(address), 60 * 1000);
    link.href = address;
    link.download = `${file.name.replace(/\.html?$/i, "")}.replaced-${timeInName(file.lastModified)}.html`;
    link.click();
}

// The time of a dated backup, from its name.
function backupTime(name: string): number {
    const match = /(\d{4}-\d{2}-\d{2})T(\d\d)-(\d\d)-(\d\d)-(\d\d\d)Z\.html$/.exec(name);
    return match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : NaN;
}

// Whether one of the dated backups `names` was made less than `minutes` ago. One dated later
// than now does not count: the clock of the device that made it may be ahead.
function hasRecent(names: Set<string>, minutes: number): boolean {
    const now = Date.now();
    return [...names].some(name => {
        const age = now - backupTime(name);
        return age >= 0 && age < minutes * MINUTE_MS;
    });
}

// The dated backups in `dir`, the backup folder of the wiki named `prefix`.
async function datedBackups(dir: FileSystemDirectoryHandle, prefix: string): Promise<string[]> {
    const names: string[] = [];
    for await (const [name, handle] of dir.entries()) {
        if (handle.kind === "file" && isOwnBackup(name, prefix)) {
            names.push(name);
        }
    }
    return names;
}

// A file size as file managers show it.
function formatSize(bytes: number): string {
    if (bytes < 1e3) {
        return `${bytes} bytes`;
    }
    if (bytes < 1e6) {
        return `${Math.round(bytes / 1e3)} kB`;
    }
    return bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
}

// The dated backups to delete so that `keep` stay, spread over time. 0 keeps all.
// To get the wiki back as it was at some moment, one takes the newest backup made before it, so
// deleting a backup leaves a gap from the one before it up to the one after it. While there are too
// many, this deletes the backup that leaves the smallest gap compared with the age of the one after
// it. Recent backups stay close together, older ones further apart, and the last save before a
// break stays. The newest and the oldest always stay, except that 1 keeps only the newest.
function backupsToRemove(names: string[], keep: number, now: number): string[] {
    if (keep === 0 || names.length <= keep) {
        return [];
    }
    const oldestFirst = names.map(name => ({ name, time: backupTime(name) })).sort((a, b) => a.time - b.time);
    if (keep === 1) {
        return oldestFirst.slice(0, -1).map(backup => backup.name);
    }
    const kept = oldestFirst.slice();
    while (kept.length > keep) {
        let remove = 1;
        let smallest = Infinity;
        for (let i = 1; i < kept.length - 1; i++) {
            const gap = (kept[i + 1].time - kept[i - 1].time) / Math.max(now - kept[i + 1].time, MINUTE_MS);
            if (gap < smallest) {
                smallest = gap;
                remove = i;
            }
        }
        kept.splice(remove, 1);
    }
    const stay = new Set(kept.map(backup => backup.name));
    return names.filter(name => !stay.has(name));
}

// The folder in backups/ for the wiki file `fileName`: its name without .html, unless another
// wiki in the same folder has that name too (notes.html and notes.htm), then the full name.
async function backupFolderName(dir: FileSystemDirectoryHandle, fileName: string): Promise<string> {
    const stemOf = (name: string) => name.replace(/\.html?$/i, "");
    const stem = stemOf(fileName);
    if (stem === fileName || stem === "") {
        return fileName;
    }
    for await (const [name, handle] of dir.entries()) {
        if (handle.kind === "file" && name.toLowerCase() !== fileName.toLowerCase()
            && /\.html?$/i.test(name) && stemOf(name).toLowerCase() === stem.toLowerCase()) {
            return fileName;
        }
    }
    return stem;
}

// Whether this page is a backup opened in a tab: read from the folder, at a blob: address, or
// from its own file, backups/<wiki>/<wiki>.<time>.html.
export function isBackupCopy(): boolean {
    if (window.location.protocol === "blob:") {
        return true;
    }
    try {
        const ownFile = new RegExp(`/${BACKUP_FOLDER_NAME}/([^/]+)/\\1\\.${BACKUP_TIME}\\.html$`);
        return ownFile.test(decodeURIComponent(window.location.pathname));
    } catch (err) {
        return false;
    }
}

// The folder of a wiki's backups, backups/<prefix>, where `prefix` also starts their names.
interface BackupFolder {
    wikiBackupDir: FileSystemDirectoryHandle;
    prefix: string;
}

// Writes the wiki's backups in the chosen folder, and lists them in the settings.
export class Backups {
    // Time used for the last backup name; names only ever increase within a session.
    private lastBackupTime = 0;
    // The backups listed in the settings: for the tiddler of each, its size and the address that
    // opens it, to release when it leaves the list. `listRun` tells a listing under way that it
    // is outdated.
    private listedBackups = new Map<string, { url: string, size: string }>();
    private listRun = 0;
    // For a wiki from a web server: whether the server serves the chosen folder, so that backups
    // have an address of their own, and how many times it was asked.
    private folderServed = false;
    private servedChecks = 0;
    // The dated backups in the folder of the wiki's backups, as this page last listed them and
    // changed them since, so that a save does not list the folder. Null until listed, and when
    // the folder may have changed elsewhere.
    private known: { top: FileSystemDirectoryHandle, prefix: string, names: Set<string> } | null = null;

    constructor(private wiki: TWWiki, private updateStatus: (changes: Partial<SaverStatus>) => void) {}

    // The folder of the wiki's backups, backups/<prefix>, created if needed.
    private async folderFor(location: SaveLocation): Promise<BackupFolder> {
        const backupDir = await location.dirHandle!.getDirectoryHandle(BACKUP_FOLDER_NAME, { create: true });
        if (!location.backupFolder) {
            location.backupFolder = await backupFolderName(location.dirHandle!, location.fileHandle.name);
        }
        const prefix = location.backupFolder;
        return { wikiBackupDir: await backupDir.getDirectoryHandle(prefix, { create: true }), prefix };
    }

    // Saves the wiki file with `write`, after a backup of `text` unless one was made less than
    // "Minutes between backups" ago, then prunes and lists the backups. `replace`: "Replace",
    // which keeps the file's version first. `untouched`: the file is as this tab last wrote it,
    // so the backups are as this page knows them.
    async saveWith(location: SaveLocation, text: string, replace: boolean, untouched: boolean, write: () => Promise<void>) {
        if (!untouched) {
            this.known = null;
        }
        const minutes = wholeNumber(this.wiki, MINUTES_BETWEEN_BACKUPS_FIELD, DEFAULT_MINUTES_BETWEEN_BACKUPS);
        // Between backups, only the wiki file is written, and backups/ is not opened: on Android,
        // opening a file or a folder by its name reads the whole folder.
        const known = location.backupFolder ? this.knownIn(location, location.backupFolder) : null;
        if (!replace && known && hasRecent(known, minutes)) {
            logDebug("No backup: one was made less than %o minutes ago", minutes);
            await write();
            return;
        }
        const folder = await this.folderFor(location);
        const replaced = replace ? await this.keepReplaced(location, folder) : undefined;
        if (!hasRecent(await this.namesIn(location, folder.wikiBackupDir, folder.prefix), minutes)) {
            await this.save(location, folder, text);
        }
        await write();
        await this.saved(location, folder, replaced);
    }

    // The dated backups that this page knows in `location`'s folder of backups, or null.
    private knownIn(location: SaveLocation, prefix: string): Set<string> | null {
        const known = this.known;
        return known && known.top === location.dirHandle && known.prefix === prefix ? known.names : null;
    }

    // A backup this page creates, from then on among those it knows.
    private async create(location: SaveLocation, { wikiBackupDir, prefix }: BackupFolder, name: string): Promise<FileSystemFileHandle> {
        const handle = await wikiBackupDir.getFileHandle(name, { create: true });
        const names = this.knownIn(location, prefix);
        if (names) {
            names.add(name);
        }
        return handle;
    }

    // The dated backups in `dir`, the folder of `location`'s backups: as this page knows them,
    // or listed, and then known.
    private async namesIn(location: SaveLocation, dir: FileSystemDirectoryHandle, prefix: string): Promise<Set<string>> {
        let names = this.knownIn(location, prefix);
        if (!names) {
            names = new Set(await datedBackups(dir, prefix));
            this.known = { top: location.dirHandle!, prefix, names };
        }
        return names;
    }

    // Before "Replace" writes over the wiki file: keeps the file's version as a backup, dated
    // when it was changed, and gives its name. Nothing to keep when it is empty, or as this page
    // last wrote it.
    private async keepReplaced(location: SaveLocation, folder: BackupFolder): Promise<string | undefined> {
        const file = await location.fileHandle.getFile();
        if (file.size === 0 || isOwnWrite(location, file)) {
            return undefined;
        }
        const { wikiBackupDir, prefix } = folder;
        let time = file.lastModified;
        while (await hasFile(wikiBackupDir, backupName(time, prefix))) {
            time++;
        }
        logDebug("Keeping the replaced version as %o", backupName(time, prefix));
        await writeFile(await this.create(location, folder, backupName(time, prefix)), file);
        return backupName(time, prefix);
    }

    // Before the wiki file is written: a backup of `text`.
    private async save(location: SaveLocation, folder: BackupFolder, text: string) {
        // Strictly increasing, so two saves in the same millisecond keep separate backups.
        this.lastBackupTime = Math.max(Date.now(), this.lastBackupTime + 1);
        const backupFileName = backupName(this.lastBackupTime, folder.prefix);
        logDebug("Backing up wiki file to %o", backupFileName);
        await writeFile(await this.create(location, folder, backupFileName), text);
    }

    // Once the wiki file is written: prunes and lists the backups. A save that did not happen
    // deletes none. `replaced`: the backup "Replace" kept in this save, which is left alone.
    private async saved(location: SaveLocation, { wikiBackupDir, prefix }: BackupFolder, replaced?: string) {
        try {
            await this.prune(location, wikiBackupDir, prefix, replaced);
        } catch (err) {
            // E.g. a backup deleted elsewhere: the folder is listed again.
            this.known = null;
            logDebug("Could not remove old backups: %o", err);
        }
        try {
            const names = await this.namesIn(location, wikiBackupDir, prefix);
            await this.list(location.dirHandle!, wikiBackupDir, prefix, location.fileHandle.name, [...names]);
        } catch (err) {
            logDebug("Could not list the backups: %o", err);
        }
    }

    // Deletes dated backups so that the number to keep stay, spread over time. Other files, and
    // `spared`, are left alone.
    private async prune(location: SaveLocation, wikiBackupDir: FileSystemDirectoryHandle, prefix: string, spared?: string) {
        const keep = wholeNumber(this.wiki, BACKUPS_TO_KEEP_FIELD, DEFAULT_BACKUPS_TO_KEEP);
        if (keep === 0) {
            return;
        }
        const names = await this.namesIn(location, wikiBackupDir, prefix);
        for (const name of backupsToRemove([...names].filter(name => name !== spared), keep, Date.now())) {
            logDebug("Removing old backup %o", name);
            await wikiBackupDir.removeEntry(name);
            names.delete(name);
        }
    }

    // On opening the wiki: lists the backups of `wikiFileName` in the remembered folder, creating
    // nothing there.
    async listRemembered(dir: FileSystemDirectoryHandle, wikiFileName: string) {
        try {
            const folder = await backupFolderName(dir, wikiFileName);
            const backups = await (await dir.getDirectoryHandle(BACKUP_FOLDER_NAME)).getDirectoryHandle(folder);
            await this.list(dir, backups, folder, wikiFileName, await datedBackups(backups, folder));
        } catch (err) {
            logDebug("No backups to list yet: %o", err);
        }
    }

    // Lists the wiki's backups for the settings: the newest, each with the time of its save, its
    // size and an address that opens it in a tab. A backup never changes, so those already listed
    // are not read again. `top` is the chosen folder, with the wiki file `wikiFileName`, and
    // `dir` the folder of the wiki's backups in it, backups/<prefix>, with the dated backups
    // `dated`.
    private async list(top: FileSystemDirectoryHandle, dir: FileSystemDirectoryHandle, prefix: string, wikiFileName: string, dated: string[]) {
        const run = ++this.listRun;
        const folder = `${top.name}/${BACKUP_FOLDER_NAME}/${prefix}`;
        const address = await this.backupsAddress(top, prefix, wikiFileName);
        const all = dated.slice().sort((a, b) => backupTime(b) - backupTime(a));
        const names = all.slice(0, MAX_LISTED_BACKUPS);
        const titleOf = (name: string) => `${BACKUP_LIST_PREFIX}${folder}/${name}`;
        const shown = new Set(names.map(titleOf));
        const files = new Map<string, File>();
        for (const name of names) {
            if (!this.listedBackups.has(titleOf(name))) {
                files.set(name, await (await dir.getFileHandle(name)).getFile());
            }
        }
        if (run !== this.listRun) {
            return; // a later listing, or another folder, came meanwhile
        }
        this.unlist(title => !shown.has(title));
        for (const name of names) {
            const title = titleOf(name);
            const listed = this.listedBackups.get(title);
            const file = files.get(name);
            const size = listed ? listed.size : formatSize(file!.size);
            // The backup's own address when it has one, also for a backup listed before that was
            // known. Otherwise one made from the file, which lasts as long as this page, so that
            // a tab opened from it can be reloaded.
            let url = listed ? listed.url : "";
            if (address !== null) {
                if (url.startsWith("blob:")) {
                    window.URL.revokeObjectURL(url);
                }
                url = address + encodeURIComponent(name);
            } else if (!url) {
                url = window.URL.createObjectURL(file!);
            }
            if (!listed || listed.url !== url) {
                this.listedBackups.set(title, { url, size });
                this.wiki.addTiddler({ title, name, saved: $tw.utils.stringifyDate(new Date(backupTime(name))), size, url });
            }
        }
        this.openTreeFolders(folder);
        this.updateStatus({ "backup-folder": folder, "backups-more": all.length > names.length ? String(all.length - names.length) : "" });
    }

    // Where the wiki's backups are from this page, as a relative address, or null. They have one
    // when the page's address reaches the folder. A backup then opens as the file it is, and the
    // tab shows where it is. Otherwise a backup is read from the folder instead.
    private async backupsAddress(top: FileSystemDirectoryHandle, prefix: string, wikiFileName: string): Promise<string | null> {
        return await this.pageIsIn(top, wikiFileName) ? `${BACKUP_FOLDER_NAME}/${encodeURIComponent(prefix)}/` : null;
    }

    // Whether the page's address reaches the files of `top`, the chosen folder, so that a file
    // there has an address relative to the page. It does when the page is the wiki file
    // `wikiFileName` in `top`, since the folder is then the page's own:
    // - for a wiki opened at a file:// address, when the page's file name is in the folder;
    // - for a wiki from a web server, when the server serves the folder.
    // A wiki from a website, or from a file whose address is not a path (Android), does not.
    async pageIsIn(top: FileSystemDirectoryHandle, wikiFileName: string | null): Promise<boolean> {
        // The loader serves the files beside the wiki.
        if (await loaderWiki()) {
            return true;
        }
        if (hasFilePath()) {
            const pageFile = pageFileName();
            return !!pageFile && await hasFile(top, pageFile);
        }
        if (isServedFromFS() || !wikiFileName) {
            return false;
        }
        if (!this.folderServed && this.servedChecks < MAX_SERVED_CHECKS) {
            try {
                const wikiFile = await (await top.getFileHandle(wikiFileName)).getFile();
                // A file just created has nothing to compare yet.
                if (wikiFile.size > 0) {
                    this.servedChecks++;
                    this.folderServed = await pageIsServedFrom(wikiFile);
                }
            } catch (err) {
                logDebug("Could not read the wiki file to compare: %o", err);
            }
        }
        return this.folderServed;
    }

    // In the tree, opens the folders from the chosen one down to the backups, so that the files
    // show. A folder the user has opened or closed before is left as they left it.
    private openTreeFolders(folder: string) {
        let path = BACKUP_LIST_PREFIX;
        for (const part of folder.split("/")) {
            path += `${part}/`;
            if (!this.wiki.getTiddler(TREE_STATE_PREFIX + path)) {
                this.wiki.addTiddler({ title: TREE_STATE_PREFIX + path, text: "show" });
            }
        }
    }

    // Takes off the list the backups, by tiddler title, that `leaving` selects, and releases
    // their addresses.
    private unlist(leaving: (title: string) => boolean) {
        for (const [title, { url }] of [...this.listedBackups]) {
            if (leaving(title)) {
                if (url.startsWith("blob:")) {
                    window.URL.revokeObjectURL(url);
                }
                this.wiki.deleteTiddler(title);
                this.listedBackups.delete(title);
            }
        }
    }

    // Empties the list: the folder is forgotten, gone, or about to change.
    clear() {
        this.listRun++;
        this.unlist(() => true);
        this.folderServed = false;
        this.servedChecks = 0;
        this.updateStatus({ "backup-folder": "", "backups-more": "" });
    }
}
