/*\
title: $:/plugins/theophile.dev/nativesaver-files/uploader.js
type: application/javascript
module-type: uploader

For the File Uploads plugin: writes a tiddler's file into a folder beside the wiki, which Native
Saver gives.

\*/

// The name File Uploads knows this uploader by, in its settings.
export const name = "nativesaver";

const FOLDER_CONFIG = "$:/config/nativesaver-files/folder";
const DEFAULT_FOLDER = "files";
const NO_FOLDER = "The wiki's folder cannot be written to now.";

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

// The wiki's folder, from the saver plugin, when files written there can be opened from the
// wiki. Null when that plugin is missing, or cannot write there now: it never asks the user.
export async function wikiFolder(): Promise<FileSystemDirectoryHandle | null> {
    try {
        return await require("$:/plugins/slaymaker1907/browser-nativesaver/folder.js").wikiFolder() || null;
    } catch (err) {
        return null;
    }
}

// A name that is one part of a path: nothing a file system takes for a separator or refuses.
const onePart = (text: string) => text.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^[. ]+|[. ]+$/g, "");

// The folder for the files, beside the wiki file: the one named in the settings.
function filesFolderName(): string {
    return onePart($tw.wiki.getTiddlerText(FOLDER_CONFIG, DEFAULT_FOLDER)) || DEFAULT_FOLDER;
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

// Where `blob` goes in `dir`: under `name`, or "name-2" and so on while another file has that
// name, so that no file is replaced. A file with the same content is the file already.
async function placeFor(dir: FileSystemDirectoryHandle, name: string, blob: Blob): Promise<{ name: string, written: boolean }> {
    const dot = name.lastIndexOf(".");
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let count = 1; ; count++) {
        const candidate = count === 1 ? name : `${stem}-${count}${extension}`;
        let file: File;
        try {
            file = await (await dir.getFileHandle(candidate)).getFile();
        } catch (err) {
            if (err && (err as { name?: string }).name === "NotFoundError") {
                return { name: candidate, written: false };
            }
            throw err;
        }
        if (await sameContent(file, blob)) {
            return { name: candidate, written: true };
        }
    }
}

// File Uploads' logger, which writes to the console.
interface Logger {
    log(...parts: unknown[]): void;
}

class Uploader {
    private folder: FileSystemDirectoryHandle | null = null;

    // The alerts of File Uploads do not say why a file was not moved: the console does.
    constructor(private logger?: Logger) {}

    initialize(callback: (error?: unknown) => void) {
        wikiFolder().then(folder => {
            this.folder = folder;
            if (!folder && this.logger) {
                this.logger.log(NO_FOLDER);
            }
            callback(folder ? undefined : NO_FOLDER);
        });
    }

    uploadFile(item: UploadItem, callback: (error: unknown, info: UploadInfo) => void) {
        this.write(item).then(
            address => callback(null, { title: item.title, canonical_uri: address, uploadComplete: true }),
            error => {
                if (this.logger) {
                    this.logger.log(`Could not move "${item.title}" out of the wiki:`, error);
                }
                callback(error || "error", { title: item.title });
            });
    }

    deinitialize(callback: () => void) {
        callback();
    }

    // Writes the tiddler's file and gives its address from the wiki. The tiddler is emptied
    // once this ends well: it only does for a file that is whole on the disk.
    private async write(item: UploadItem): Promise<string> {
        if (!this.folder) {
            throw new Error(NO_FOLDER);
        }
        const folderName = filesFolderName();
        const dir = await this.folder.getDirectoryHandle(folderName, { create: true });
        const blob = item.getBlob();
        const place = await placeFor(dir, fileNameFor(item.filename || item.title, item.type), blob);
        if (!place.written) {
            const handle = await dir.getFileHandle(place.name, { create: true });
            const writable = await handle.createWritable();
            try {
                await writable.write(blob);
            } catch (err) {
                // While the writable is open, Chrome keeps a swap file beside the file.
                await writable.abort().catch(() => {});
                throw err;
            }
            await writable.close();
            if ((await handle.getFile()).size !== blob.size) {
                throw new Error(`"${place.name}" was not written whole.`);
            }
        }
        return `${encodeURIComponent(folderName)}/${encodeURIComponent(place.name)}`;
    }
}

export function create(params?: { logger?: Logger }) {
    return new Uploader(params && params.logger);
}
