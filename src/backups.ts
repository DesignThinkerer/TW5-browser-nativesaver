/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/backups.js
type: application/javascript
module-type: library

The wiki's dated backups: their names, which ones to delete, and their list in the settings.

\*/
import { compressedPage, markedAsBackup, sizeOf } from "./compressed";
import { getSaverStyle, logDebug, SaverStyle, setting, TWWiki, YES } from "./config";
import { errorName, errorText, SaveError } from "./errors";
import { ensurePermission } from "./files";
import { IsThisPage, isOwnWrite, rememberedWikiFile, SaveLocation } from "./location";
import { SaverStatus } from "./status";
import { forgetServerAnswers, pageIsIn } from "./server";
import { StorageEntry, WikiStorage } from "./storage";

declare const $tw: any;

const BACKUP_FOLDER_NAME = "backups";
const BACKUPS_TO_KEEP_FIELD = "backups-to-keep";
const DEFAULT_BACKUPS_TO_KEEP = 20;
const MINUTES_BETWEEN_BACKUPS_FIELD = "minutes-between-backups";
const DEFAULT_MINUTES_BETWEEN_BACKUPS = 10;
const COMPRESS_BACKUPS_FIELD = "compress-backups?";
// The settings list the wiki's backups, each a tiddler under this prefix: its file name, the time
// of its save, its size, and an address that opens it. At most this many, the newest.
const BACKUP_LIST_PREFIX = "$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/";
const MAX_LISTED_BACKUPS = 100;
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

// For "Replace": the wiki file in use or remembered, as it is, when it has a version to keep.
// `found`: its name in the remembered folder, as found when the wiki opened. Asks for Chrome's
// permission if needed: this runs on the click.
export async function fileToReplace(wiki: TWWiki, location: SaveLocation | null, isThisPage: IsThisPage, found: string | null = null): Promise<File | null> {
    if (location) {
        await ensurePermission(location.permissionHandle, true);
    }
    const handle = location ? location.fileHandle : await rememberedWikiFile(wiki, isThisPage, found, true);
    return handle ? replacedFile(handle, location) : null;
}

// "Replace" and "Combine and save", on the click: the file's version is kept first. With backups,
// the save keeps it; without, or where the server does not list its files (`noBackups`), `file`
// gives it, or null when it has none, and it is downloaded now. If it cannot be, nothing is
// replaced: this throws.
export async function keepFirst(wiki: TWWiki, noBackups: boolean, file: () => Promise<File | null>): Promise<void> {
    if (getSaverStyle(wiki) === SaverStyle.SingleFileVersionBackup && !noBackups) {
        return;
    }
    try {
        const version = await file();
        if (version) {
            await downloadReplaced(version);
        }
    } catch (err) {
        throw err instanceof SaveError && err.needs ? err
            : new SaveError(`Not replaced: the file's version could not be downloaded first (${errorText(err)}).`, err);
    }
}

// "Replace" without backups, where the plugin writes no other file: downloads `file`, the wiki
// file as it is now, about to be replaced, as notes.replaced-<when it was changed>.html. This
// runs on the click.
export async function downloadReplaced(file: File): Promise<void> {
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

// The time of a dated backup, from its name.
function backupTime(name: string): number {
    const match = /(\d{4}-\d{2}-\d{2})T(\d\d)-(\d\d)-(\d\d)-(\d\d\d)Z\.html$/.exec(name);
    return match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : NaN;
}

// Whether one of the dated backups `names` was made less than `minutes` ago. One dated later
// than now does not count: the clock of the device that made it may be ahead.
function hasRecent(names: Iterable<string>, minutes: number): boolean {
    const now = Date.now();
    return [...names].some(name => {
        const age = now - backupTime(name);
        return age >= 0 && age < minutes * MINUTE_MS;
    });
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
// wiki beside it has that name too (notes.html and notes.htm), then the full name.
async function backupFolderName(storage: WikiStorage, fileName: string): Promise<string> {
    const stemOf = (name: string) => name.replace(/\.html?$/i, "");
    const stem = stemOf(fileName);
    if (stem === fileName || stem === "") {
        return fileName;
    }
    const clash = (await storage.list("")).some(entry => entry.kind === "file" && entry.name.toLowerCase() !== fileName.toLowerCase()
        && /\.html?$/i.test(entry.name) && stemOf(entry.name).toLowerCase() === stem.toLowerCase());
    return clash ? fileName : stem;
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

// Whether this page is a backup put back in place of the wiki file, where the tiddler files plugin
// asks, or will once it reaches the folder: the backup's tiddlers, or the newer files. Until then
// the page has other tiddlers than the files, and is not in sync with the tabs that have those.
export function isUnansweredBackup(wiki: TWWiki): boolean {
    const page = window.document;
    const text = (title: string) => String(wiki.getTiddler(title)?.fields.text);
    return Boolean(page && page.querySelector("#nativesaver-tiddlers-open") && page.querySelector('meta[name="tw-nativesaver-backup"]'))
        && text("$:/config/nativesaver-tiddlers/enabled") === "yes"
        && /^(ask|wait)$/.test(text("$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state"));
}

// Runs `then` each time that changes, as it does with the answer.
export function onAnswer(wiki: TWWiki, then: () => void) {
    let due = isUnansweredBackup(wiki);
    if (window.document && window.document.querySelector('meta[name="tw-nativesaver-backup"]')) {
        wiki.addEventListener("change", () => {
            const wasDue = due;
            due = isUnansweredBackup(wiki);
            if (due !== wasDue) {
                then();
            }
        });
    }
}

// Where the wiki's backups go: beside the wiki file, in backups/.
export interface BackupPlace {
    // The files beside the wiki.
    storage: WikiStorage;
    wikiFileName: string;
    // The name of the chosen folder, which starts the paths in the list, or "" on a server,
    // where they start at backups/.
    folderName: string;
    // Whether the page's address reaches the files, so that a backup has an address relative
    // to the page.
    linked(): Promise<boolean>;
}

// The backups of the wiki file of `location`, in the chosen folder.
export function placeOf(location: SaveLocation): BackupPlace {
    const dir = location.dirHandle!;
    return placeIn(dir, location.fileHandle.name, location.storage!);
}

// The backups of the wiki file `wikiFileName` in `dir`, whose files `storage` gives.
export function placeIn(dir: FileSystemDirectoryHandle, wikiFileName: string, storage: WikiStorage): BackupPlace {
    return { storage, wikiFileName, folderName: dir.name, linked: () => pageIsIn(dir, wikiFileName) };
}

// The folder of a wiki's backups, backups/<prefix>, where `prefix` also starts their names.
interface BackupFolder {
    place: BackupPlace;
    prefix: string;
}

// The path of the folder of backups, or of the backup `name` in it.
const pathIn = ({ prefix }: BackupFolder, name?: string) => `${BACKUP_FOLDER_NAME}/${prefix}${name ? "/" + name : ""}`;

// The dated backups in `folder`. NotFoundError when it does not exist yet.
async function datedBackups(folder: BackupFolder): Promise<StorageEntry[]> {
    return (await folder.place.storage.list(pathIn(folder))).filter(entry => entry.kind === "file" && isOwnBackup(entry.name, folder.prefix));
}

// Writes the wiki's backups beside it, and lists them in the settings.
export class Backups {
    // Time used for the last backup name; names only ever increase within a session.
    private lastBackupTime = 0;
    // The backups listed in the settings: for the tiddler of each, its size and the address that
    // opens it, to release when it leaves the list. `listRun` tells a listing under way that it
    // is outdated.
    private listedBackups = new Map<string, { url: string, size: string }>();
    private listRun = 0;
    // The dated backups in the folder of the wiki's backups, by name, as this page last listed
    // them and changed them since, so that a save does not list the folder. Null until listed,
    // and when the folder may have changed elsewhere.
    private known: { storage: WikiStorage, prefix: string, entries: Map<string, StorageEntry> } | null = null;
    // The folder in backups/ of the wiki file, once found: finding it lists the wiki's folder.
    private prefixOf: { storage: WikiStorage, wikiFileName: string, prefix: string } | null = null;
    // A storage that does not list its files, such as a server: no backups are kept there.
    private unsupported: WikiStorage | null = null;

    constructor(private wiki: TWWiki, private updateStatus: (changes: Partial<SaverStatus>) => void) {}

    // The folder of the backups of `place`'s wiki file, backups/<prefix>. Nothing is created:
    // the first backup creates it.
    private async folderFor(place: BackupPlace): Promise<BackupFolder> {
        const found = this.prefixOf;
        if (found && found.storage === place.storage && found.wikiFileName === place.wikiFileName) {
            return { place, prefix: found.prefix };
        }
        const prefix = await backupFolderName(place.storage, place.wikiFileName);
        this.prefixOf = { storage: place.storage, wikiFileName: place.wikiFileName, prefix };
        return { place, prefix };
    }

    // Saves the wiki file with `write`, after a backup of `text` unless one was made less than
    // "Minutes between backups" ago, then prunes and lists the backups. `replaced`: for
    // "Replace", gives the file's version to keep first, or null. `untouched`: the file is as
    // this tab last wrote it, so the backups are as this page knows them. Where the storage
    // does not list its files, only the wiki file is written, and the status says so.
    async saveWith(place: BackupPlace, text: string, replaced: (() => Promise<File | null>) | null, untouched: boolean, write: () => Promise<void>) {
        if (this.unsupported === place.storage) {
            await write();
            return;
        }
        if (!untouched) {
            this.known = null;
        }
        const minutes = wholeNumber(this.wiki, MINUTES_BETWEEN_BACKUPS_FIELD, DEFAULT_MINUTES_BETWEEN_BACKUPS);
        // Between backups, only the wiki file is written, and backups/ is not opened: on Android,
        // opening a file or a folder by its name reads the whole folder.
        const found = this.prefixOf;
        const known = found && found.storage === place.storage && found.wikiFileName === place.wikiFileName ? this.knownIn(place.storage, found.prefix) : null;
        if (!replaced && known && hasRecent(known.keys(), minutes)) {
            logDebug("No backup: one was made less than %o minutes ago", minutes);
            await write();
            return;
        }
        let folder: BackupFolder;
        let kept: string | undefined;
        try {
            folder = await this.folderFor(place);
            kept = replaced ? await this.keepReplaced(folder, await replaced()) : undefined;
            if (!hasRecent((await this.entriesIn(folder)).keys(), minutes)) {
                await this.save(folder, text);
            }
        } catch (err) {
            if (errorName(err) !== "NotSupportedError") {
                throw err;
            }
            this.noBackups(place.storage);
            if (replaced) {
                throw new SaveError("Not replaced: the file's version could not be kept as a backup, because the server does not list its files.", err);
            }
            await write();
            return;
        }
        await write();
        await this.saved(folder, kept);
    }

    // The dated backups that this page knows in `storage`, in the folder of backups `prefix`, by
    // name, or null.
    private knownIn(storage: WikiStorage, prefix: string): Map<string, StorageEntry> | null {
        const known = this.known;
        return known && known.storage === storage && known.prefix === prefix ? known.entries : null;
    }

    // A backup this page creates, marked as one, and compressed unless the settings say otherwise,
    // from then on among those it knows.
    private async create(folder: BackupFolder, name: string, content: string | Blob) {
        const backup = await markedAsBackup(content);
        const page = setting(this.wiki, COMPRESS_BACKUPS_FIELD) === YES ? await compressedPage(backup, name) : backup;
        await folder.place.storage.write(pathIn(folder, name), page);
        const entries = this.knownIn(folder.place.storage, folder.prefix);
        if (entries) {
            entries.set(name, { kind: "file", name, size: sizeOf(page), lastModified: Date.now() });
        }
    }

    // The dated backups in `folder`, by name: as this page knows them, or listed, and then known.
    private async entriesIn(folder: BackupFolder): Promise<Map<string, StorageEntry>> {
        let entries = this.knownIn(folder.place.storage, folder.prefix);
        if (!entries) {
            let dated: StorageEntry[] = [];
            try {
                dated = await datedBackups(folder);
            } catch (err) {
                if (errorName(err) !== "NotFoundError") {
                    throw err;
                }
            }
            entries = new Map(dated.map(entry => [entry.name, entry]));
            this.known = { storage: folder.place.storage, prefix: folder.prefix, entries };
        }
        return entries;
    }

    // Before "Replace" writes over the wiki file: keeps `file`, the file's version, as a backup,
    // dated when it was changed, and gives its name. Nothing to keep without one.
    private async keepReplaced(folder: BackupFolder, file: File | null): Promise<string | undefined> {
        if (!file) {
            return undefined;
        }
        const entries = await this.entriesIn(folder);
        let time = file.lastModified;
        while (entries.has(backupName(time, folder.prefix))) {
            time++;
        }
        const name = backupName(time, folder.prefix);
        logDebug("Keeping the replaced version as %o", name);
        await this.create(folder, name, file);
        return name;
    }

    // Before the wiki file is written: a backup of `text`.
    private async save(folder: BackupFolder, text: string) {
        // Strictly increasing, so two saves in the same millisecond keep separate backups, and
        // past a backup with the name, e.g. made before the clock went back.
        const entries = await this.entriesIn(folder);
        let time = Math.max(Date.now(), this.lastBackupTime + 1);
        while (entries.has(backupName(time, folder.prefix))) {
            time++;
        }
        this.lastBackupTime = time;
        const name = backupName(time, folder.prefix);
        logDebug("Backing up wiki file to %o", name);
        await this.create(folder, name, text);
    }

    // Once the wiki file is written: prunes and lists the backups. A save that did not happen
    // deletes none. `replaced`: the backup "Replace" kept in this save, which is left alone.
    private async saved(folder: BackupFolder, replaced?: string) {
        try {
            await this.prune(folder, replaced);
        } catch (err) {
            // E.g. a backup deleted elsewhere: the folder is listed again.
            this.known = null;
            logDebug("Could not remove old backups: %o", err);
        }
        try {
            await this.list(folder, [...(await this.entriesIn(folder)).values()]);
        } catch (err) {
            logDebug("Could not list the backups: %o", err);
        }
    }

    // Deletes dated backups so that the number to keep stay, spread over time. Other files, and
    // `spared`, are left alone.
    private async prune(folder: BackupFolder, spared?: string) {
        const keep = wholeNumber(this.wiki, BACKUPS_TO_KEEP_FIELD, DEFAULT_BACKUPS_TO_KEEP);
        if (keep === 0) {
            return;
        }
        const entries = await this.entriesIn(folder);
        for (const name of backupsToRemove([...entries.keys()].filter(name => name !== spared), keep, Date.now())) {
            logDebug("Removing old backup %o", name);
            await folder.place.storage.delete(pathIn(folder, name));
            entries.delete(name);
        }
    }

    // On opening the wiki: lists the backups at `place`, creating nothing there.
    async listRemembered(place: BackupPlace) {
        try {
            const folder = await this.folderFor(place);
            const dated = await datedBackups(folder);
            this.known = { storage: place.storage, prefix: folder.prefix, entries: new Map(dated.map(entry => [entry.name, entry])) };
            await this.list(folder, dated);
        } catch (err) {
            if (errorName(err) === "NotSupportedError") {
                this.noBackups(place.storage);
            } else {
                logDebug("No backups to list yet: %o", err);
            }
        }
    }

    // The storage does not list its files: no backups are kept there, until the place changes.
    private noBackups(storage: WikiStorage) {
        logDebug("The server does not list its files: no backups are kept there");
        this.unsupported = storage;
        this.updateStatus({ "no-backups": "yes", "backup-folder": "", "backups-more": "" });
    }

    // Lists the wiki's backups for the settings: the newest of `dated`, those in `folder`, each
    // with the time of its save, its size and an address that opens it in a tab. A backup never
    // changes, so those already listed are not read again.
    private async list(folder: BackupFolder, dated: StorageEntry[]) {
        const run = ++this.listRun;
        const { place, prefix } = folder;
        const shownFolder = `${place.folderName ? place.folderName + "/" : ""}${BACKUP_FOLDER_NAME}/${prefix}`;
        // The backups' own addresses when they have one, so that a backup opens as the file it
        // is, and the tab shows where it is. Otherwise a backup is read, for an address made
        // from the file, which lasts as long as this page, so that a tab opened from it can be
        // reloaded.
        const address = await place.linked() ? `${BACKUP_FOLDER_NAME}/${encodeURIComponent(prefix)}/` : null;
        const all = dated.slice().sort((a, b) => backupTime(b.name) - backupTime(a.name));
        const entries = all.slice(0, MAX_LISTED_BACKUPS);
        const titleOf = (name: string) => `${BACKUP_LIST_PREFIX}${shownFolder}/${name}`;
        const shown = new Set(entries.map(entry => titleOf(entry.name)));
        const files = new Map<string, File>();
        if (address === null) {
            for (const entry of entries) {
                if (!this.listedBackups.has(titleOf(entry.name))) {
                    files.set(entry.name, await place.storage.read(pathIn(folder, entry.name)));
                }
            }
        }
        if (run !== this.listRun) {
            return; // a later listing, or another folder, came meanwhile
        }
        this.unlist(title => !shown.has(title));
        for (const entry of entries) {
            const title = titleOf(entry.name);
            const listed = this.listedBackups.get(title);
            const size = listed ? listed.size : formatSize(entry.size);
            // Also for a backup listed before its own address was known.
            let url = listed ? listed.url : "";
            if (address !== null) {
                if (url.startsWith("blob:")) {
                    window.URL.revokeObjectURL(url);
                }
                url = address + encodeURIComponent(entry.name);
            } else if (!url) {
                url = window.URL.createObjectURL(files.get(entry.name)!);
            }
            if (!listed || listed.url !== url) {
                this.listedBackups.set(title, { url, size });
                this.wiki.addTiddler({ title, name: entry.name, saved: $tw.utils.stringifyDate(new Date(backupTime(entry.name))), size, url });
            }
        }
        this.openTreeFolders(shownFolder);
        this.updateStatus({ "backup-folder": shownFolder, "backups-more": all.length > entries.length ? String(all.length - entries.length) : "", "no-backups": "" });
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

    // Lists the backups for whichever target (PUT server, active folder or remembered folder) is known.
    async listFor(server: { backupPlace: BackupPlace } | null, location: SaveLocation | null, rememberedPlace: BackupPlace | null): Promise<void> {
        const place = server ? server.backupPlace : location ? location.dirHandle && placeOf(location) : rememberedPlace;
        if (place) {
            await this.listRemembered(place);
        }
    }

    // Another synced tab saved: backups/ may hold a new backup or have removed old ones.
    invalidateKnown() {
        this.known = null;
    }

    // Empties the list and forgets the folder: it is forgotten, gone, or about to change.
    clear() {
        this.listRun++;
        this.unlist(() => true);
        this.known = null;
        this.prefixOf = null;
        this.unsupported = null;
        forgetServerAnswers();
        this.updateStatus({ "backup-folder": "", "backups-more": "", "no-backups": "" });
    }
}
