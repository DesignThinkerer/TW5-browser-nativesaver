/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/location.js
type: application/javascript
module-type: library

Where saves go: the file or folder the user picks, or the one remembered.

\*/
import { logDebug, SaverStyle, setting, TWWiki, UNIQUE_PLUGIN_ID, usesFolder, wikiFileNameSetting } from "./config";
import { getWikiFileName, isServedFromFS, pageFileName } from "./page";
import { errorName, goneMessage, locationError, notAllowedMessage, SaveError } from "./errors";
import { ensurePermission, folderExists, hasFile } from "./files";
import { canUseIndexedDB, forgetRememberedHandle, pageHash, readRememberedHandle, rememberHandle } from "./remembered";
import { handleStorage, WikiStorage } from "./storage";

// The pickers' id. Chrome opens a picker in the folder chosen last with the same id on the same
// site, and all pages opened from disk are one site: each wiki has its own, from its address.
// Made when the wiki opens (see the saver's startup), so that a click opens the picker at once.
let pickerIdMade: Promise<string> | null = null;
export function pickerId(): Promise<string> {
    if (!pickerIdMade) {
        // Letters, digits, "_" and "-", at most 32 characters, or Chrome throws.
        pickerIdMade = pageHash().then(hash => hash.slice(0, 32), () => UNIQUE_PLUGIN_ID);
    }
    return pickerIdMade;
}

// Asks for the wiki file. The picker starts in the folder used last time (same id) with the
// page's own file name filled in. Whatever file is chosen is used without asking again: the picker
// has already emptied it, and Chrome asks before replacing an existing file.
const requestFileHandle = async (wiki: TWWiki) => {
    const handle = await window.showSaveFilePicker({
        types: [{
            description: "HTML file",
            accept: {
                "text/html": [
                    ".html",
                    ".htm"
                ]
            }
        }],
        id: await pickerId(),
        suggestedName: pageFileName() || await getWikiFileName(wiki)
    } as any);
    logDebug("Received file handle: %o", handle)
    return handle;
}

// Asks the user for the folder that holds the wiki file. The picker opens in the folder of
// `startIn` when given (the file chosen before, in one-file mode). Write access is asked for
// with the folder: without it, the first save asks again, and needs a click to.
const requestDirectoryHandle = async (startIn?: FileSystemHandle) => {
    const handle = await window.showDirectoryPicker({
        id: await pickerId(),
        mode: "readwrite",
        ...(startIn ? { startIn } : {})
    } as any);
    logDebug("Received directory handle: %o", handle)
    return handle;
}

// Whether a file has this page's revision mark: the page was opened from it, or saved it.
export type IsThisPage = (file: File) => Promise<boolean>;

// The names of the HTML files directly in `dir`: those with this page's revision mark, and all.
// One that cannot be read, e.g. deleted meanwhile, is not taken for this page's.
async function htmlFilesIn(dir: FileSystemDirectoryHandle, isThisPage: IsThisPage): Promise<{ own: string[], all: string[] }> {
    const own: string[] = [];
    const all: string[] = [];
    for await (const [name, handle] of dir.entries()) {
        if (handle.kind === "file" && /\.html?$/i.test(name)) {
            all.push(name);
            if (await (handle as FileSystemFileHandle).getFile().then(isThisPage).catch(() => false)) {
                own.push(name);
            }
        }
    }
    return { own, all };
}

// The wiki file's name when the user said it, or the page's address does: "Wiki filename", else
// the file the page was opened from. A page from a website with neither has no file yet, and is
// named as TiddlyWiki names downloads, from its title. A page opened from disk has a file,
// whose name owes nothing to the wiki's title: it is looked for in the folder.
export async function givenWikiFileName(wiki: TWWiki): Promise<string | null> {
    const named = wikiFileNameSetting(wiki) || pageFileName();
    return named || isServedFromFS() ? named : getWikiFileName(wiki);
}

// The wiki file's name in `dir`, as far as it can be told without asking. For a page opened
// from disk at an address without a name, that is `found`, the name found when the wiki opened,
// else the one file in `dir` with this page's revision mark; null when no file or several have
// it, or the folder cannot be read. Once another tab has saved the file, it has another mark.
export async function knownWikiFileName(dir: FileSystemDirectoryHandle, wiki: TWWiki, isThisPage: IsThisPage, found: string | null = null): Promise<string | null> {
    const given = await givenWikiFileName(wiki);
    if (given || found) {
        return given || found;
    }
    try {
        const { own } = await htmlFilesIn(dir, isThisPage);
        return own.length === 1 ? own[0] : null;
    } catch (err) {
        logDebug("Could not look for the wiki file in the folder: %o", err);
        return null;
    }
}

// Asks before saving the wiki as a new file in a folder that doesn't have it.
async function confirmNewFileIn(dir: FileSystemDirectoryHandle, name: string, interactive: boolean): Promise<void> {
    if (await hasFile(dir, name)) {
        return;
    }
    if (!interactive) {
        throw new SaveError(`"${dir.name}" has no "${name}".`, undefined, "ask");
    }
    if (!window.confirm(`"${dir.name}" has no "${name}".\n\nDo you wish to save the wiki there as a new file?`)) {
        throw new SaveError(`"${dir.name}" has no "${name}".`, undefined, "cancelled");
    }
}

// The wiki file's name in `dir`. A wiki opened from disk has its own file somewhere, and a
// folder remembered from an earlier visit (`remembered`) had the wiki file: the user is asked
// where the file would be created, or cannot be told for sure:
// - a name that is given, and a folder without it: whether to create the file;
// - no name, and one file with this page's revision mark: that file, without a question;
// - no HTML file: whether to create one, named as TiddlyWiki names downloads;
// - one HTML file: whether it is the wiki;
// - several: "Wiki filename" has to say which.
// Declining stops the save, like cancelling the picker. Autosaves don't ask: they stop, for a
// save to ask.
export async function wikiFileNameIn(dir: FileSystemDirectoryHandle, wiki: TWWiki, isThisPage: IsThisPage, interactive = true, remembered = false): Promise<string> {
    const given = await givenWikiFileName(wiki);
    if (given) {
        if (isServedFromFS() || remembered) {
            await confirmNewFileIn(dir, given, interactive);
        }
        return given;
    }
    const { own, all } = await htmlFilesIn(dir, isThisPage);
    if (own.length === 1) {
        return own[0];
    }
    if (all.length === 0) {
        const name = await getWikiFileName(wiki);
        await confirmNewFileIn(dir, name, interactive);
        return name;
    }
    if (all.length > 1) {
        throw new SaveError(`"${dir.name}" has several HTML files. Set "Wiki filename" to the one you opened.`, undefined, "choose");
    }
    const doubt = `"${all[0]}" in "${dir.name}" may not be the file you opened.`;
    if (!interactive) {
        throw new SaveError(doubt, undefined, "ask");
    }
    if (!window.confirm(`${doubt}\n\nDo you wish to save the wiki to it?`)) {
        throw new SaveError("Not saved: no file was chosen.", undefined, "cancelled");
    }
    return all[0];
}

// A handle, whether the user just picked it, and whether it is stored for the next visits.
interface CachedHandle<T> {
    handle: T;
    picked: boolean;
    remembered: boolean;
}

// Whether the browser allows writing to `handle`, the remembered one. It is asked when it does
// not yet, and `interactive` allows: autosaves never show a prompt, they stop for a save to ask.
// A refusal stops the save too, rather than opening a picker the user did not ask for. False
// when the handle cannot be asked at all: another one is picked.
async function allowsWriting(handle: FileSystemHandle, interactive: boolean): Promise<boolean> {
    const needed = `Your browser needs permission to save to "${handle.name}".`;
    try {
        let status = await handle.queryPermission({ mode: "readwrite" });
        if (status !== "granted" && !interactive) {
            throw new SaveError(needed, undefined, "allow");
        }
        if (status !== "granted") {
            status = await handle.requestPermission({ mode: "readwrite" });
        }
        logDebug("Permission to write to the remembered %s: %o", handle.kind, status);
        if (status === "granted") {
            return true;
        }
        throw new SaveError(notAllowedMessage(handle.name), undefined, "allow");
    } catch (err) {
        if (err instanceof SaveError) {
            throw err;
        }
        logDebug("Could not ask for permission on the remembered %s: %o", handle.kind, err);
        if (errorName(err) === "SecurityError") {
            // Asking needs a click. Ask for permission then, rather than for another file.
            throw new SaveError(needed, err, "allow");
        }
        return false;
    }
}

// The handle of `kind` remembered for this wiki, once the browser allows writing to it, or one
// the user picks with `pick`, remembered in its place. `pick` gets the handle remembered for
// the other save style, if any, for its picker to start in. `skipRemembered`: the user asked to
// choose. `interactive` is false for autosaves, which never open a picker or a permission
// prompt: they stop, for a save to ask.
async function rememberedOrPicked<T extends FileSystemHandle>(wiki: TWWiki, kind: T["kind"], pick: (previous?: FileSystemHandle) => Promise<T>, skipRemembered: boolean, interactive: boolean): Promise<CachedHandle<T>> {
    const previous = skipRemembered ? null : await readRememberedHandle(wiki);
    if (previous && previous.kind === kind && await allowsWriting(previous, interactive)) {
        return { handle: previous as T, picked: false, remembered: true };
    }
    if (!interactive) {
        throw new SaveError(`Not saved: no ${kind === "file" ? "file" : "folder"} chosen yet.`, undefined, "choose");
    }
    const handle = await pick(previous || undefined);
    return { handle, picked: true, remembered: await rememberHandle(wiki, handle) };
}

export const getFileHandle = (wiki: TWWiki, skipRemembered = false, interactive = true) =>
    rememberedOrPicked<FileSystemFileHandle>(wiki, "file", () => requestFileHandle(wiki), skipRemembered, interactive);

// `startIn`: where the folder picker opens when nothing else is known, such as the file used so far.
// `fileName` is the wiki file's name in a folder the user just picked. It is found before the
// folder is remembered, so that a folder whose question the user declines is not kept.
export const getDirectoryHandle = async (wiki: TWWiki, isThisPage: IsThisPage, skipRemembered = false, startIn?: FileSystemHandle, interactive = true) => {
    let fileName: string | undefined;
    const chosen = await rememberedOrPicked<FileSystemDirectoryHandle>(wiki, "directory", async previous => {
        const handle = await requestDirectoryHandle(previous || startIn);
        fileName = await wikiFileNameIn(handle, wiki, isThisPage);
        return handle;
    }, skipRemembered, interactive);
    return { ...chosen, fileName };
};

// The size and modification time of the wiki file right after this tab wrote it.
export interface FileStamp {
    lastModified: number;
    size: number;
}

// Where the saver writes, once chosen.
export interface SaveLocation {
    style: SaverStyle;
    fileHandle: FileSystemFileHandle;
    dirHandle?: FileSystemDirectoryHandle;
    // The handle the permission was granted on (the folder, when saves go through it).
    permissionHandle: FileSystemHandle;
    // What this page knows of the file, for the check before each save:
    // - unverified: a file this page has not written yet, remembered or in a folder. Its first
    //   save compares the file with this page. A file the user just chose is theirs to replace,
    //   so it starts false; a folder's file was not chosen, only the folder.
    // - stamp: what the file looked like after this page's last write, when that was recorded.
    //   Later saves compare against it, without reading the file.
    unverified: boolean;
    stamp: FileStamp | null;
    // In the folder: the files in the folder this page has written, which it may go back to
    // without asking while they have the stamp it left, or it recorded none.
    writtenFiles: Map<string, FileStamp | null>;
    // In the folder: the files beside the wiki, through the folder's handle.
    storage?: WikiStorage;
    // In the folder: "Wiki filename" as it was when the file was found. Only a change
    // of that setting moves the saves to another file; a new title of the wiki does not.
    nameSetting: string;
    // Whether it is stored for the next visits.
    remembered: boolean;
    // Whether the user just chose it in a picker.
    picked: boolean;
}

// The file of `location`, in use, when it was chosen as one file and `style` saves to the folder,
// or the other way round: the picker for the new style opens next to it.
export function fileOfOtherStyle(location: SaveLocation | null, style: SaverStyle): FileSystemHandle | undefined {
    return location && usesFolder(location.style) !== usesFolder(style) ? location.fileHandle : undefined;
}

// For "Choose the wiki folder": the file to open the folder picker next to, in use or
// remembered from one-file mode. The file picker opens where it was last used by itself.
export async function fileToStartIn(wiki: TWWiki, location: SaveLocation | null, style: SaverStyle): Promise<FileSystemHandle | undefined> {
    const inUse = fileOfOtherStyle(location, style);
    if (inUse || style === SaverStyle.SingleFile) {
        return inUse;
    }
    try {
        const remembered = await readRememberedHandle(wiki);
        return remembered && remembered.kind === "file" ? remembered : undefined;
    } catch (err) {
        return undefined;
    }
}

export const hasStamp = (file: File, stamp: FileStamp | null) => !!stamp && stamp.size === file.size && stamp.lastModified === file.lastModified;

// Whether `file`, read from the location, is as this page last wrote it.
export function isOwnWrite(location: SaveLocation, file: File): boolean {
    return hasStamp(file, location.stamp);
}

// The stamp of the file `name` in the folder of `location`, when it is as this page left it: null
// where none was recorded. Else undefined. The one in use can have that name too, in another case,
// where the file system does not tell case apart.
async function stampLeft(location: SaveLocation, name: string): Promise<FileStamp | null | undefined> {
    const left = location.writtenFiles.get(name);
    if (left === null) {
        return null;
    }
    const file = await (await location.dirHandle!.getFileHandle(name)).getFile();
    return [location.stamp, left].find(stamp => !!stamp && hasStamp(file, stamp));
}

// In the folder, follows a change of "Wiki filename" made while the page is open:
// gives the location for the next save, which goes to the new file. Nothing else moves the
// saves, such as a new title of the wiki. Asks before replacing a file that is not as this page
// left it; autosaves stop instead, for a save to ask.
export async function followWikiFileName(location: SaveLocation, wiki: TWWiki, isThisPage: IsThisPage, interactive: boolean): Promise<SaveLocation> {
    const nameSetting = wikiFileNameSetting(wiki);
    if (location.style === SaverStyle.SingleFile || nameSetting === location.nameSetting) {
        return location;
    }
    const dir = location.dirHandle!;
    // Emptied: back to the file the folder is found to hold.
    const name = nameSetting || await wikiFileNameIn(dir, wiki, isThisPage, interactive);
    if (name === location.fileHandle.name) {
        return { ...location, nameSetting };
    }
    const stamp = await hasFile(dir, name) ? await stampLeft(location, name) : null;
    if (stamp === undefined) {
        if (!interactive) {
            throw new SaveError(`"${dir.name}" already has "${name}".`, undefined, "ask");
        }
        if (!window.confirm(`"${dir.name}" already has "${name}".\n\nDo you wish to replace it with this wiki?`)) {
            throw new SaveError(`"${dir.name}" already has "${name}".`, undefined, "declined");
        }
    }
    logDebug("Wiki file name changed to %o", name);
    const fileHandle = await dir.getFileHandle(name, { create: true });
    // Another tab may have saved the previous file since this one did.
    if (location.writtenFiles.has(location.fileHandle.name)) {
        location.writtenFiles.set(location.fileHandle.name, location.stamp);
    }
    // Named by the user, so not checked against this page, but against what it left in the file.
    return { ...location, fileHandle, unverified: false, stamp: stamp || null, nameSetting };
}

// The location remembered for `style`, or, with `skipRemembered` or none remembered, one the
// user chooses. `forgetGone` forgets the remembered one when it no longer exists.
export async function findLocation(wiki: TWWiki, isThisPage: IsThisPage, style: SaverStyle, skipRemembered: boolean, startIn: FileSystemHandle | undefined, interactive: boolean, forgetGone: () => Promise<void>): Promise<SaveLocation> {
    // Whether the remembered folder turned out to be gone. An autosave that stops because
    // nothing is chosen yet also needs a choice, but must not forget what is remembered.
    let gone = false;
    try {
        if (style === SaverStyle.SingleFile) {
            const { handle: fileHandle, picked, remembered } = await getFileHandle(wiki, skipRemembered, interactive);
            return { style, fileHandle, permissionHandle: fileHandle, remembered, picked, unverified: !picked, stamp: null, writtenFiles: new Map(), nameSetting: "" };
        }
        const nameSetting = wikiFileNameSetting(wiki);
        const { handle: dirHandle, picked, remembered, fileName } = await getDirectoryHandle(wiki, isThisPage, skipRemembered, startIn, interactive);
        if (!picked && !(await folderExists(dirHandle))) {
            gone = true;
            throw new SaveError(goneMessage(dirHandle.name), undefined, "choose");
        }
        // A remembered folder is asked about its file as a new pick is.
        const wikiFileName = fileName || await wikiFileNameIn(dirHandle, wiki, isThisPage, interactive, true);
        logDebug("Filename of wiki is: %o", wikiFileName);
        const fileHandle = await dirHandle.getFileHandle(wikiFileName, { create: true });
        // The user chose the folder, not the file in it: its first save is checked.
        return { style, fileHandle, dirHandle, permissionHandle: dirHandle, remembered, picked, unverified: true, stamp: null, writtenFiles: new Map(), storage: handleStorage(dirHandle), nameSetting };
    } catch (err) {
        if (gone || errorName(err) === "NotFoundError") {
            await forgetGone();
        }
        throw errorName(err) === "NotFoundError" ? new SaveError(goneMessage(), err, "choose") : locationError(err);
    }
}

// The wiki file remembered from an earlier visit: the file, or the one in the folder, when it can
// be told (`found` as in knownWikiFileName). Asks for permission first when `interactive`.
export async function rememberedWikiFile(wiki: TWWiki, isThisPage: IsThisPage, found: string | null = null, interactive = false): Promise<FileSystemFileHandle | null> {
    const handle = await readRememberedHandle(wiki);
    if (!handle) {
        return null;
    }
    if (interactive) {
        await ensurePermission(handle, true);
    }
    if (handle.kind === "file") {
        return handle as FileSystemFileHandle;
    }
    const name = await knownWikiFileName(handle as FileSystemDirectoryHandle, wiki, isThisPage, found);
    return name ? await (handle as FileSystemDirectoryHandle).getFileHandle(name) : null;
}

// After a change of "Remember the wiki file between visits", with `location` in use, if any. With
// it, that file or folder is remembered for the next visits. Without it, what is remembered is
// deleted: every page opened from disk could read it. This visit keeps its file. Gives the status.
export async function rememberIfAllowed(wiki: TWWiki, location: SaveLocation | null): Promise<{ remembered?: "yes" | "no" }> {
    const allowed = canUseIndexedDB(wiki);
    if (!allowed) {
        await forgetRememberedHandle();
    } else if (!location) {
        return {};
    }
    const remembered = allowed && !!location && await rememberHandle(wiki, location.permissionHandle);
    if (location) {
        location.remembered = remembered;
    }
    return { remembered: remembered ? "yes" : "no" };
}

export function locationName(location: SaveLocation): string {
    return location.dirHandle ? `${location.dirHandle.name}/${location.fileHandle.name}` : location.fileHandle.name;
}

export async function permissionHandleFor(wiki: TWWiki, hasServer: boolean, location: SaveLocation | null, hasPickers: boolean): Promise<FileSystemHandle | null> {
    if (hasServer || !hasPickers) {
        return null;
    }
    return location ? location.permissionHandle : readRememberedHandle(wiki);
}
