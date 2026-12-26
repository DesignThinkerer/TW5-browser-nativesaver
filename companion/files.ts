/*\
title: $:/plugins/theophile.dev/nativesaver-files/files.js
type: application/javascript
module-type: library

The files moved out of the wiki: those no tiddler points to any more, putting them back into their
tiddlers, and whether there are some in a wiki with a password.

\*/
import { filesFolderName, wikiStorage } from "./uploader";

const ENABLED_CONFIG = "$:/config/nativesaver-files/enabled";
// What the settings show: the files no tiddler points to, or why they are not known; what
// putting the files back would do, to confirm; and what it did.
const UNUSED = "$:/temp/plugins/theophile.dev/nativesaver-files/unused";
const ASK = "$:/temp/plugins/theophile.dev/nativesaver-files/put-back-ask";
const PUT_BACK = "$:/temp/plugins/theophile.dev/nativesaver-files/put-back";
const NO_STORAGE = "The files beside the wiki cannot be read now.";
const NOTHING = "No tiddler points to a file beside the wiki";
// How often putting the files back looks whether File Uploads has finished moving one out.
const WAIT_MS = 200;

// The files beside the wiki, as the saver plugin gives them (its storage.js).
interface Storage {
    list(path: string): Promise<{ kind: "file" | "directory", name: string, size: number }[]>;
    read(path: string): Promise<File>;
}

// The escapes of a part of an address decoded, as the browser does: a "%" that is no escape stays.
const decoded = (part: string) => part.replace(/(%[0-9a-f]{2})+/gi, escapes => {
    try {
        return decodeURIComponent(escapes);
    } catch (err) {
        return escapes;
    }
});

// The path from the wiki's folder of the file at `uri`, an address relative to the wiki, with
// "." and ".." resolved as the browser does. Null for an absolute address, or one above the folder.
function pathIn(uri: string): string | null {
    if (/^[a-z][a-z0-9+.-]*:|^[\/?#]/i.test(uri)) {
        return null;
    }
    const names: string[] = [];
    for (const name of uri.split(/[?#]/)[0].split("/").map(decoded)) {
        if (name === "..") {
            if (!names.length) {
                return null;
            }
            names.pop();
        } else if (name !== "." && name !== "") {
            names.push(name);
        }
    }
    return names.length ? names.join("/") : null;
}

// The files the system makes in a folder, which no wiki uses: hidden ones, Thumbs.db, desktop.ini.
const isSystemFile = (name: string) => /^\.|^(thumbs\.db|desktop\.ini)$/i.test(name);

// The tiddlers that point to a file beside the wiki, by the file's path, among those `filter` gives.
function pointedTo(filter = "[has[_canonical_uri]]"): Map<string, string[]> {
    const found = new Map<string, string[]>();
    for (const title of $tw.wiki.filterTiddlers(filter) as string[]) {
        const path = pathIn($tw.wiki.getTiddler(title).fields._canonical_uri);
        if (path) {
            found.set(path, (found.get(path) || []).concat(title));
        }
    }
    return found;
}

// Whether the wiki has a password: TiddlyWiki encrypts the wiki file with it, not the files beside it.
export const hasPassword = (): boolean => $tw.wiki.getTiddlerText("$:/isEncrypted") === "yes";
// Whether a tiddler points to a file beside the wiki. In a draft, the address may be half typed.
export const hasFiles = (): boolean => pointedTo("[has[_canonical_uri]!is[draft]]").size > 0;

// A file size as file managers show it, as the saver's list of backups does.
function formatSize(bytes: number): string {
    if (bytes < 1e3) {
        return `${bytes} bytes`;
    }
    if (bytes < 1e6) {
        return `${Math.round(bytes / 1e3)} kB`;
    }
    return bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
}

// The files under `path`, in its folders too, with their size. None when it is not there.
async function filesUnder(storage: Storage, path: string): Promise<{ path: string, size: number }[]> {
    let entries;
    try {
        entries = await storage.list(path);
    } catch (err) {
        if (err && (err as { name?: string }).name === "NotFoundError") {
            return [];
        }
        throw err;
    }
    const found: { path: string, size: number }[] = [];
    for (const entry of entries.filter(entry => !isSystemFile(entry.name))) {
        const at = `${path}/${entry.name}`;
        found.push(...(entry.kind === "directory" ? await filesUnder(storage, at) : [{ path: at, size: entry.size }]));
    }
    return found;
}

// For the settings: the files of the folder that no tiddler points to, with their size and the
// total, or why they are not known.
export async function listUnused() {
    let fields;
    try {
        const storage = await wikiStorage() as Storage | null;
        if (!storage) {
            throw new Error(NO_STORAGE);
        }
        // In any letter case, as Windows and macOS find a file: a file is listed only when no
        // tiddler can point to it.
        const used = new Set(Array.from(pointedTo("[all[tiddlers+shadows]has[_canonical_uri]]").keys(), path => path.toLowerCase()));
        const unused = (await filesUnder(storage, filesFolderName())).filter(file => !used.has(file.path.toLowerCase()))
            .sort((one, other) => one.path < other.path ? -1 : one.path > other.path ? 1 : 0);
        fields = {
            list: $tw.utils.stringifyList(unused.map(file => file.path)),
            labels: $tw.utils.stringifyList(unused.map(file => `${file.path} (${formatSize(file.size)})`)),
            size: formatSize(unused.reduce((total, file) => total + file.size, 0)),
            text: ""
        };
    } catch (err) {
        fields = { list: "", labels: "", size: "", text: (err as Error).message || String(err) };
    }
    $tw.wiki.addTiddler({ title: UNUSED, ...fields });
}

// A file's bytes as base64, as TiddlyWiki keeps an image in its tiddler. Written out: TiddlyWiki's
// own base64 is for text, its readFileContent() needs a FileReader, and its sandbox on a server
// has neither FileReader nor btoa().
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64Of(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let text = "";
    for (let at = 0; at < bytes.length; at += 3) {
        const n = (bytes[at] << 16) | ((bytes[at + 1] || 0) << 8) | (bytes[at + 2] || 0);
        text += BASE64[n >> 18] + BASE64[(n >> 12) & 63] + (at + 1 < bytes.length ? BASE64[(n >> 6) & 63] : "=") + (at + 2 < bytes.length ? BASE64[n & 63] : "=");
    }
    return text;
}

// The total size of the files at `paths`, from the listings of their folders, or null where a
// folder cannot be listed. A file that is not listed counts for nothing: it cannot be read.
async function sizeOf(storage: Storage, paths: string[]): Promise<number | null> {
    const listed = new Map<string, number>();
    for (const folder of new Set(paths.map(path => path.slice(0, Math.max(path.lastIndexOf("/"), 0))))) {
        let entries;
        try {
            entries = await storage.list(folder);
        } catch (err) {
            if (err && (err as { name?: string }).name === "NotFoundError") {
                continue;
            }
            return null;
        }
        for (const entry of entries.filter(entry => entry.kind === "file")) {
            listed.set((folder ? `${folder}/${entry.name}` : entry.name).toLowerCase(), entry.size);
        }
    }
    return paths.reduce((total, path) => total + (listed.get(path.toLowerCase()) || 0), 0);
}

// For the settings: what putting the files back would do, for the user to confirm: how many files,
// and their size where their folders can be listed. Nothing changes yet.
export async function askPutBack() {
    $tw.wiki.deleteTiddler(ASK);
    $tw.wiki.deleteTiddler(PUT_BACK);
    const storage = await wikiStorage() as Storage | null;
    const paths = Array.from(pointedTo().keys());
    if (!storage || !paths.length) {
        $tw.wiki.addTiddler({ title: PUT_BACK, text: storage ? NOTHING : NO_STORAGE });
        return;
    }
    const size = await sizeOf(storage, paths);
    const files = (paths.length === 1 ? "1 file" : `${paths.length} files`) + (size === null ? "" : ` (${formatSize(size)})`);
    $tw.wiki.addTiddler({ title: ASK, text: `Put ${files} back into the wiki? The wiki file grows by at least ${paths.length === 1 ? "its" : "their"} size, and moving files out is disabled.` });
}

// Forgets what the settings show about the files beside the wiki: they are another wiki's, or
// another folder's.
export function forgetFound() {
    for (const title of [UNUSED, ASK, PUT_BACK]) {
        $tw.wiki.deleteTiddler(title);
    }
}

// A note of `sentences`: a full stop after each when there are several.
const note = (sentences: string[]) => sentences.length === 1 ? sentences[0] : sentences.map(sentence => sentence + ".").join(" ");

// Whether a tiddler of `type` holds a file as base64. TiddlyWiki says so for the types it knows. For
// any other one, e.g. video/quicktime or application/x-yaml, undefined: the file tells.
const isBinary = (type: string = "text/vnd.tiddlywiki"): boolean | undefined => {
    const info = $tw.config.contentTypeInfo[type];
    return info ? info.encoding === "base64" : /^text\//.test(type) ? false : undefined;
};
const isBinaryTiddler = (title: string) => isBinary(($tw.wiki.getTiddler(title) || { fields: {} }).fields.type || undefined);

// The content of `file` for a tiddler, as `binary` says: base64, or text. Undefined: text, unless
// it has what no text has, a zero byte or bytes that are not UTF-8.
async function contentOf(file: File, binary: boolean | undefined): Promise<string> {
    const text = binary ? "" : await file.text();
    return binary || (binary === undefined && /[\0\ufffd]/.test(text)) ? base64Of(await file.arrayBuffer()) : text;
}

let puttingBack = false;

// Puts the files beside the wiki back into the tiddlers that point to them, after disabling moving
// files out: File Uploads would move them out again. One it is moving out now is put back once it
// is there. The files stay where they are.
export async function putBack() {
    if (puttingBack) {
        return;
    }
    puttingBack = true;
    try {
        $tw.wiki.deleteTiddler(ASK);
        const storage = await wikiStorage() as Storage | null;
        if (!storage) {
            $tw.wiki.addTiddler({ title: PUT_BACK, text: NO_STORAGE });
            return;
        }
        $tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: "no" });
        while ($tw.uploadHandler && $tw.uploadHandler.isDirty()) {
            await new Promise(resolve => setTimeout(resolve, WAIT_MS));
        }
        let count = 0;
        const failed: string[] = [];
        for (const [path, titles] of pointedTo()) {
            // The file's content, once for each encoding its tiddlers need.
            const content: Record<string, string> = {};
            try {
                const file = await storage.read(path);
                for (const binary of new Set(titles.map(isBinaryTiddler))) {
                    content[String(binary)] = await contentOf(file, binary);
                }
            } catch (err) {
                failed.push(path);
                continue;
            }
            // The tiddlers as they are now: one deleted, or pointed elsewhere, meanwhile stays as it is.
            let put = false;
            for (const title of titles) {
                const tiddler = $tw.wiki.getTiddler(title);
                const text = tiddler && pathIn(tiddler.fields._canonical_uri || "") === path ? content[String(isBinaryTiddler(title))] : undefined;
                if (text !== undefined) {
                    $tw.wiki.addTiddler(new $tw.Tiddler(tiddler, { text, _canonical_uri: undefined }));
                    put = true;
                }
            }
            count += put ? 1 : 0;
        }
        const plain = hasPassword() ? ", not encrypted" : "";
        const told: string[] = count === 0 ? (failed.length ? [] : [NOTHING]) : count === 1 ? ["Put 1 file back into its tiddler", `It stays beside the wiki${plain}`] : [`Put ${count} files back into their tiddlers`, `They stay beside the wiki${plain}`];
        if (failed.length) {
            told.push(`Could not read: ${failed.join(", ")}`);
        }
        told.push("Moving files out is now disabled");
        $tw.wiki.addTiddler({ title: PUT_BACK, text: note(told) });
    } finally {
        puttingBack = false;
    }
}
