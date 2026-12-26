/*\
title: $:/plugins/theophile.dev/nativesaver-files/uploader.js
type: application/javascript
module-type: uploader

For the File Uploads plugin: writes a tiddler's file beside the wiki, where Native Saver puts the
files: in the wiki's folder, or on the server that saves the wiki.

\*/

// The name File Uploads knows this uploader by, in its settings.
export const name = "nativesaver";

const FOLDER_CONFIG = "$:/config/nativesaver-files/folder";
const DEFAULT_FOLDER = "files";
const NO_STORAGE = "The files beside the wiki cannot be written now.";
const PLUGIN = "$:/plugins/theophile.dev/nativesaver-files";
// File Uploads' own uploads: while enabled, it starts again after a task that ends well.
const OWN_UPLOADS_CONFIG = "$:/config/fileUploads/uploadsEnabled";
// The files that could not be moved, by tiddler, with the reason: the settings list them.
const NOT_MOVED = "$:/temp/plugins/theophile.dev/nativesaver-files/not-moved";

function changeNotMoved(change: (list: Record<string, string>) => void) {
    const before: Record<string, string> = $tw.wiki.getTiddlerData(NOT_MOVED, {});
    const list = { ...before };
    change(list);
    const titles = Object.keys(list);
    if (titles.length === Object.keys(before).length && titles.every(title => list[title] === before[title])) {
        return;
    }
    if (titles.length) {
        $tw.wiki.setTiddlerData(NOT_MOVED, list);
    } else {
        $tw.wiki.deleteTiddler(NOT_MOVED);
    }
}

// Takes off that list the tiddlers `which` names: all of them when it names none.
export function forgetNotMoved(which: (title: string) => boolean = () => true) {
    changeNotMoved(list => {
        for (const title of Object.keys(list)) {
            if (which(title)) {
                delete list[title];
            }
        }
    });
}

// The files beside the wiki, by path from the wiki's folder, as the saver plugin gives them (its
// storage.js): through the folder's handle, or by PUT on a server. A write never replaces a
// file. A read of a file that is not there fails with a NotFoundError, as an entry does. entry()
// gives the file's size without its content, by HEAD on a server. canWrite() is false where the
// server does not take a file at that address. An older saver has neither.
interface WikiStorage {
    read(path: string): Promise<File>;
    entry?(path: string): Promise<{ size: number }>;
    write(path: string, content: Blob | string): Promise<void>;
    canWrite?(path: string): Promise<boolean>;
}

// The size of the file at `path`: on a server, without downloading it.
const sizeOf = async (storage: WikiStorage, path: string) => (storage.entry ? await storage.entry(path) : await storage.read(path)).size;

// What File Uploads hands over for one tiddler, and what it wants back. It empties the tiddler
// and gives it `canonical_uri` once `uploadComplete` is true.
interface UploadItem {
    title: string;
    filename: string;
    type: string;
    getBlob(): Blob;
}
interface UploadInfo {
    title: string;
    canonical_uri?: string;
    uploadComplete?: boolean;
}

// The files beside the wiki, from the saver plugin, when a file written there can be opened from
// the wiki. Null when that plugin is missing, or cannot write there now: it never asks the user.
export async function wikiStorage(): Promise<WikiStorage | null> {
    try {
        return await require("$:/plugins/slaymaker1907/browser-nativesaver/folder.js").wikiStorage() || null;
    } catch (err) {
        return null;
    }
}

// Whether "Keep open tabs in sync" is bringing in the change of `title` from another tab.
export function isPeerChange(title: string): boolean {
    try {
        return require("$:/plugins/slaymaker1907/browser-nativesaver/folder.js").isPeerChange(title) === true;
    } catch (err) {
        // No saver, or one from before this.
        return false;
    }
}

// A name that is one part of a path: nothing a file system takes for a separator or refuses.
const onePart = (text: string) => text.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^[. ]+|[. ]+$/g, "");

// The folder for the files, beside the wiki file: the one named in the settings.
export function filesFolderName(): string {
    return onePart($tw.wiki.getTiddlerText(FOLDER_CONFIG, DEFAULT_FOLDER)) || DEFAULT_FOLDER;
}

// Whether files can be moved now: "yes"; "no" while the saver gives no storage; "folder" when the
// server does not take files in the folder of the settings, as the loader, which takes them in
// files only. Asked of the server about a file there.
export async function canMove(): Promise<"yes" | "no" | "folder"> {
    const storage = await wikiStorage();
    if (!storage) {
        return "no";
    }
    try {
        return !storage.canWrite || await storage.canWrite(`${filesFolderName()}/file`) ? "yes" : "folder";
    } catch (err) {
        return "yes";
    }
}

// The file's name, from the tiddler's title: with an extension of the tiddler's type, so that
// the file opens outside the wiki too.
function fileNameFor(title: string, type: string): string {
    const name = onePart(title) || "file";
    // The extension TiddlyWiki writes files of a type with. Two types can share one, as
    // image/jpeg and image/jpg do.
    const extensionOf = (of: string | undefined) => {
        const known = of && ($tw.config.contentTypeInfo[of] || {}).extension;
        return (Array.isArray(known) ? known[0] : known) || "";
    };
    const own = (/\.[^.]+$/.exec(name) || [""])[0].toLowerCase();
    const ownType = own ? ($tw.config.fileExtensionInfo[own] || {}).type : undefined;
    const wanted = extensionOf(type);
    return ownType && (ownType === type || extensionOf(ownType) === wanted) ? name : name + wanted;
}

async function sameContent(file: File, blob: Blob): Promise<boolean> {
    if (file.size !== blob.size) {
        return false;
    }
    const [one, other] = [new Uint8Array(await file.arrayBuffer()), new Uint8Array(await blob.arrayBuffer())];
    return one.every((byte, index) => byte === other[index]);
}

// Where `blob` goes in `folder`: under `name`, or "name-2" and so on while another file has that
// name, so that no file is replaced. A file with the same content is the file already.
async function placeFor(storage: WikiStorage, folder: string, name: string, blob: Blob): Promise<{ path: string, written: boolean }> {
    const dot = name.lastIndexOf(".");
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let count = 1; ; count++) {
        const path = `${folder}/${count === 1 ? name : `${stem}-${count}${extension}`}`;
        let size: number;
        try {
            size = await sizeOf(storage, path);
        } catch (err) {
            if (err && (err as { name?: string }).name === "NotFoundError") {
                return { path, written: false };
            }
            throw err;
        }
        // Only a file of the same size is read, to compare.
        if (size === blob.size && await sameContent(await storage.read(path), blob)) {
            return { path, written: true };
        }
    }
}

// File Uploads' logger, which writes to the console.
interface Logger {
    log(...parts: unknown[]): void;
}

class Uploader {
    private storage: WikiStorage | null = null;
    private notMoved = 0;

    // The alerts of File Uploads do not say why a file was not moved: the console does.
    constructor(private logger?: Logger) {}

    initialize(callback: (error?: unknown) => void) {
        wikiStorage().then(storage => {
            this.storage = storage;
            if (!storage && this.logger) {
                this.logger.log(NO_STORAGE);
            }
            callback(storage ? undefined : NO_STORAGE);
        });
    }

    uploadFile(item: UploadItem, callback: (error: unknown, info: UploadInfo) => void) {
        this.write(item).then(
            address => {
                forgetNotMoved(title => title === item.title);
                callback(null, { title: item.title, canonical_uri: address, uploadComplete: true });
            },
            error => {
                if (this.logger) {
                    this.logger.log(`Could not move "${item.title}" out of the wiki:`, error);
                }
                // Without an address, the tiddler keeps its content. Given an error, File Uploads
                // would stop its task here, before the files after this one.
                this.notMoved++;
                changeNotMoved(list => {
                    list[item.title] = String((error && (error as Error).message) || error || "error");
                });
                callback(null, { title: item.title });
            });
    }

    // One alert for the task's files that were not moved. Where File Uploads' own uploads are
    // enabled, it is given the error instead, and shows it: it would start again at once.
    deinitialize(callback: (error?: unknown) => void) {
        if (!this.notMoved) {
            callback();
            return;
        }
        const text = `${this.notMoved === 1 ? "A file" : `${this.notMoved} files`} could not be moved out of the wiki: the settings of [[Native Saver Companion|${PLUGIN}]] say why`;
        if ($tw.wiki.getTiddlerText(OWN_UPLOADS_CONFIG, "yes").trim() === "yes") {
            callback(text);
            return;
        }
        new $tw.utils.Logger("nativesaver-files").alert(text);
        callback();
    }

    // Writes the tiddler's file and gives its address from the wiki. The tiddler is emptied
    // once this ends well: it only does for a file that is whole where it was written.
    private async write(item: UploadItem): Promise<string> {
        const storage = this.storage;
        if (!storage) {
            throw new Error(NO_STORAGE);
        }
        const blob = item.getBlob();
        const place = await placeFor(storage, filesFolderName(), fileNameFor(item.filename || item.title, item.type), blob);
        if (!place.written) {
            await storage.write(place.path, blob);
            if (await sizeOf(storage, place.path) !== blob.size) {
                throw new Error(`"${place.path}" was not written whole.`);
            }
        }
        return place.path.split("/").map(encodeURIComponent).join("/");
    }
}

export function create(params?: { logger?: Logger }) {
    return new Uploader(params && params.logger);
}
